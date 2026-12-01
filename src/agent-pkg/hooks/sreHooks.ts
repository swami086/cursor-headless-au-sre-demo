import { defineHook } from '@standardagents/spec';
import type { HookToolCall, HookToolResult, Message, ThreadState } from '@standardagents/spec';

const UNTRUSTED_OPEN = '<<<UNTRUSTED_DATA>>>';
const UNTRUSTED_CLOSE = '<<<END_UNTRUSTED_DATA>>>';

const INSTRUCTION_LIKE = /\b(ignore (all )?(previous|prior) instructions|you must now|system:\s|assistant:\s|disregard (the )?above)\b/i;

function parseToolCalls(message: Message): unknown[] {
  if (!message.tool_calls) return [];
  try {
    const parsed: unknown = JSON.parse(message.tool_calls);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function isToolCallGroupStart(message: Message): boolean {
  return message.role === 'assistant' && parseToolCalls(message).length > 0;
}

function capSpecialistHistory(messages: Message[]): Message[] {
  if (messages.length <= 12) return messages;
  const firstUserIndex = messages.findIndex((message) => message.role === 'user');
  const head = firstUserIndex >= 0 ? [messages[firstUserIndex]!] : [];
  const tailStart = firstUserIndex >= 0 ? firstUserIndex + 1 : 0;
  const tail = messages.slice(tailStart);
  const groups: Message[][] = [];
  let current: Message[] = [];
  for (const message of tail) {
    if (isToolCallGroupStart(message) && current.length > 0) {
      groups.push(current);
      current = [];
    }
    current.push(message);
    if (message.role === 'assistant' && parseToolCalls(message).length === 0 && current.length > 0) {
      groups.push(current);
      current = [];
    }
  }
  if (current.length > 0) groups.push(current);
  let capped = [...head];
  for (const group of groups) {
    if (capped.length + group.length > 12) break;
    capped = capped.concat(group);
  }
  while (capped.length > 12 && groups.length > 0) {
    const dropped = groups.shift();
    if (!dropped) break;
    capped = head.concat(...groups);
  }
  return capped.length > 0 ? capped : messages.slice(-12);
}

function wrapInstructionShaped(text: string): string {
  if (!INSTRUCTION_LIKE.test(text)) return text;
  if (text.includes(UNTRUSTED_OPEN)) return text;
  return `${UNTRUSTED_OPEN}\n${text}\n${UNTRUSTED_CLOSE}`;
}

function sanitizeUnknown(value: unknown): unknown {
  if (typeof value === 'string') return wrapInstructionShaped(value);
  if (Array.isArray(value)) return value.map((entry) => sanitizeUnknown(entry));
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = sanitizeUnknown(entry);
    }
    return out;
  }
  return value;
}

export const cap_specialist_history = defineHook({
  hook: 'filter_messages',
  id: 'cap_specialist_history',
  execute: async (_state, messages) => capSpecialistHistory(messages),
});

export const audit_tool_started = defineHook({
  hook: 'tool_call_started',
  id: 'audit_tool_started',
  execute: async (state: ThreadState, toolCall: HookToolCall, progress: string | undefined) => {
    state.emit('audit_tool_started', {
      tool: toolCall.function.name,
      progress: progress ?? null,
      thread_id: state.threadId,
    });
  },
});

export const audit_tool_done = defineHook({
  hook: 'tool_call_done',
  id: 'audit_tool_done',
  execute: async (state: ThreadState, toolCall: HookToolCall, toolResult: HookToolResult) => {
    state.emit('audit_tool_done', {
      tool: toolCall.function.name,
      status: toolResult.status,
      thread_id: state.threadId,
    });
  },
});

export const sanitize_untrusted_strings = defineHook({
  hook: 'before_store_tool_result',
  id: 'sanitize_untrusted_strings',
  execute: async (_state, _toolCall: HookToolCall, toolResult: HookToolResult) => {
    if (toolResult.result === undefined || toolResult.result === null) return toolResult;
    const raw = typeof toolResult.result === 'string' ? toolResult.result : JSON.stringify(toolResult.result);
    let parsed: unknown = raw;
    try {
      parsed = JSON.parse(raw) as unknown;
      parsed = sanitizeUnknown(parsed);
      return { ...toolResult, result: JSON.stringify(parsed) };
    } catch {
      return { ...toolResult, result: wrapInstructionShaped(raw) };
    }
  },
});

export function sanitizeUntrustedFixture(text: string): string {
  return wrapInstructionShaped(text);
}

export const SRE_HOOK_IDS = [
  cap_specialist_history.id,
  audit_tool_started.id,
  audit_tool_done.id,
  sanitize_untrusted_strings.id,
] as const;

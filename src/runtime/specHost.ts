import { randomUUID } from 'node:crypto';

import type {
  CodeExecution,
  CodeExecutionOptions,
  CodeExecutionResult,
  DecideOptions,
  DecisionQuestions,
  DecisionResult,
  EnvValueType,
  ExecutionState,
  FileChunk,
  FileRecord,
  FileStats,
  FindResult,
  GetMessagesOptions,
  GrepResult,
  InjectMessageInput,
  Message,
  MessageUpdates,
  MessagesResult,
  ProviderMessage,
  ProviderReasoningDetail,
  ProviderResponse,
  ProviderTool,
  ProviderToolCallPart,
  QueueMessageInput,
  ReadFileStreamOptions,
  ReaddirResult,
  ScheduledEffect,
  SetEnvOptions,
  SkillsNamespace,
  StopSessionOptions,
  SubagentRegistryEntry,
  ThreadState,
  ThreadStatus,
  ToolResult,
  WriteFileOptions,
} from '@standardagents/spec';

import { VERTEX_IMPLEMENTATION_CONFIG_KEY, type VertexLlmFactory } from '../contracts/providers.ts';
import type { ExecutionMode, VertexModelDefinitionId } from '../contracts/schemas.ts';
import { SpecialistFindingSchema } from '../contracts/schemas.ts';
import { cannedFindingFor } from './cannedSpecialistFindings.ts';
import { McpClientBridge } from './mcpClientBridge.ts';
import { tokenBreakdown, TelemetryCollector } from './telemetryCollector.ts';
import { AbortRegistry } from './providers/vertexFetch.ts';
import { createVertexTransport, type VertexRuntime } from './providers/vertexTransport.ts';

export const SPEC_VERSION = '0.2.0';

export interface RuntimeTool {
  readonly name: string;
  readonly description?: string;
  readonly parameters?: Record<string, unknown>;
  readonly schema?: { parse: (input: unknown) => unknown };
  readonly execute: (state: ThreadState, args: Record<string, unknown>) => Promise<unknown>;
}

export type RuntimeHook =
  | { hook: 'filter_messages'; run: (state: ThreadState, messages: Message[]) => Promise<Message[]> }
  | { hook: 'after_system_message'; run: (state: ThreadState, content: string) => Promise<string> }
  | { hook: 'prefilter_llm_history'; run: (state: ThreadState, messages: ProviderMessage[]) => Promise<ProviderMessage[]> }
  | { hook: 'tool_call_started'; run: (state: ThreadState, call: ProviderToolCallPart, progress?: string) => Promise<void> }
  | { hook: 'tool_call_done'; run: (state: ThreadState, call: ProviderToolCallPart, result: string) => Promise<void> }
  | { hook: 'before_store_tool_result'; run: (state: ThreadState, call: ProviderToolCallPart, result: string) => Promise<string> };

export interface PromptLoopConfig {
  readonly name: string;
  readonly model: VertexLlmFactory;
  readonly systemPrompt: string;
  readonly maxSteps: number;
  readonly stopOnResponse: boolean;
  readonly parallelToolCalls: false;
  readonly sessionStop?: { readonly name: string; readonly messageProperty: string };
  readonly tools: readonly RuntimeTool[];
  readonly hooks?: readonly RuntimeHook[];
  readonly callKind?: 'parent_step' | 'specialist_step';
}

export type SpecHandler = (state: ThreadState, message?: Message) => Promise<void>;

export interface SpecPackage {
  agents?: Record<string, { handler?: string; prompt?: PromptLoopConfig; maxSessionTurns?: number }>;
  handlers?: Record<string, SpecHandler>;
  prompts?: Record<string, unknown>;
  tools?: Record<string, RuntimeTool>;
  models?: Record<string, unknown>;
  hooks?: Record<string, unknown>;
}

export interface CreateThreadInput {
  readonly id?: string;
  readonly agentId: string;
  readonly userId?: string | null;
  readonly runId?: string;
  readonly executionMode?: ExecutionMode;
  readonly modelDefinition?: VertexModelDefinitionId;
  readonly parent?: HostThread;
  readonly scopedEnv?: Readonly<Record<string, string>>;
  readonly parentCommunication?: 'implicit' | 'explicit';
  readonly sideBHuman?: boolean;
  readonly maxSessionTurns?: number;
  readonly arguments?: Readonly<Record<string, unknown>>;
}

export function handoffForReason(reason: string): 'HANDOFF_FAILED' | 'submitted' {
  return reason === 'max_side_steps' ? 'HANDOFF_FAILED' : 'submitted';
}

function normalizePackSlice(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return { events: [], specialistFindings: {} };
}

function normalizeContextCapsule(
  thread: HostThread,
  mergedArgs: Record<string, unknown>,
): Record<string, unknown> {
  const existing = mergedArgs['context_capsule'];
  if (typeof existing === 'object' && existing !== null && !Array.isArray(existing)) {
    return existing as Record<string, unknown>;
  }
  const snapshot = mergedArgs['context_snapshot_hash'];
  const hash = typeof snapshot === 'string' ? snapshot : 'aa'.repeat(32);
  const service = mergedArgs['service_name'];
  return {
    incident_id: thread.runId,
    run_id: thread.runId,
    service_node_id: typeof service === 'string' ? `svc:${service}` : 'svc:checkout-service',
    context_snapshot_hash: hash,
    causal_spine_subgraph: { nodes: [], edges: [] },
    truncation_meta: { truncated: false, node_count: 0 },
    correlated_events: [],
    domain_tags: [],
  };
}

function notImplemented(method: string): never {
  const error = new Error(`501 Not Implemented: ${method}`) as Error & {
    status: number;
    statusCode: number;
    code: string;
  };
  error.status = 501;
  error.statusCode = 501;
  error.code = 'not_implemented';
  throw error;
}

function nowMicros(): number {
  return Date.now() * 1000;
}

function cleanPath(path: string): string {
  const parts = path.split('/').filter((part) => part.length > 0 && part !== '.');
  if (parts.some((part) => part === '..')) throw new Error('path traversal');
  return parts.join('/');
}

function interpolate(
  template: string,
  args: Readonly<Record<string, unknown>>,
  env: ReadonlyMap<string, string>,
): string {
  return template.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    if (Object.prototype.hasOwnProperty.call(args, key)) return String(args[key]);
    return env.get(key) ?? '';
  });
}

function parseJsonArray(value: string | null | undefined): unknown[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function isToolCall(value: unknown): value is ProviderToolCallPart {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record['id'] === 'string'
    && typeof record['name'] === 'string'
    && typeof record['arguments'] === 'object'
    && record['arguments'] !== null;
}

function isReasoningDetail(value: unknown): value is ProviderReasoningDetail {
  if (typeof value !== 'object' || value === null) return false;
  const type = (value as { type?: unknown }).type;
  return type === 'summary' || type === 'encrypted' || type === 'text';
}

function toProviderMessages(messages: readonly Message[]): ProviderMessage[] {
  const out: ProviderMessage[] = [];
  for (const message of messages) {
    if (message.role === 'system') {
      out.push({ role: 'system', content: message.content ?? '' });
      continue;
    }
    if (message.role === 'user') {
      out.push({ role: 'user', content: message.content ?? '' });
      continue;
    }
    if (message.role === 'assistant') {
      out.push({
        role: 'assistant',
        content: message.content,
        toolCalls: parseJsonArray(message.tool_calls).filter(isToolCall),
        reasoningDetails: parseJsonArray(message.reasoning_details).filter(isReasoningDetail),
        reasoning: message.reasoning_content,
      });
      continue;
    }
    out.push({
      role: 'tool',
      toolCallId: message.tool_call_id ?? '',
      toolName: message.name ?? '',
      content: message.content ?? '',
    });
  }
  return out;
}

function toolToProvider(tool: RuntimeTool): ProviderTool {
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description ?? tool.name,
      parameters: tool.parameters,
    },
  };
}

interface FsNode {
  path: string;
  name: string;
  mimeType: string;
  isDirectory: boolean;
  data: Uint8Array;
}

interface MutableExecution {
  flowId: string;
  currentSide: 'a' | 'b';
  stepCount: number;
  sideAStepCount: number;
  sideBStepCount: number;
  stopped: boolean;
  stoppedBy?: 'a' | 'b';
  messageHistory: Message[];
  forceTurn(side: 'a' | 'b'): void;
  stop(): void;
  abortSignal: AbortSignal;
  promptPath: string[];
}

export type ThreadEmitHandler = (info: {
  readonly threadId: string;
  readonly runId: string;
  readonly event: string;
  readonly data: unknown;
}) => void | Promise<void>;

export interface SpecHostOptions {
  readonly transport?: VertexRuntime;
  readonly telemetry?: TelemetryCollector;
  readonly abortRegistry?: AbortRegistry;
  readonly package?: SpecPackage;
  readonly env?: NodeJS.ProcessEnv;
  readonly instanceEnv?: Readonly<Record<string, string>>;
  readonly onEmit?: ThreadEmitHandler;
  readonly mcpBridge?: McpClientBridge;
}

export class SpecHost {
  readonly transport: VertexRuntime;
  readonly telemetry: TelemetryCollector;
  readonly package: SpecPackage;
  readonly mcpBridge: McpClientBridge;
  private readonly threads = new Map<string, HostThread>();
  private readonly instanceEnvironment = new Map<string, string>();
  private onEmit: ThreadEmitHandler | undefined;
  readonly parentProcessEnv: NodeJS.ProcessEnv;

  constructor(options: SpecHostOptions = {}) {
    const abortRegistry = options.abortRegistry ?? new AbortRegistry();
    this.transport = options.transport ?? createVertexTransport({ abortRegistry, env: options.env });
    this.telemetry = options.telemetry ?? new TelemetryCollector();
    this.package = options.package ?? {};
    this.mcpBridge = options.mcpBridge ?? new McpClientBridge();
    this.parentProcessEnv = options.env ?? process.env;
    this.onEmit = options.onEmit;
    const source = options.instanceEnv ?? options.env ?? process.env;
    for (const [key, value] of Object.entries(source)) {
      if (typeof value === 'string') this.instanceEnvironment.set(key, value);
    }
  }

  setOnEmit(handler: ThreadEmitHandler | undefined): void {
    this.onEmit = handler;
  }

  publishEmit(info: {
    readonly threadId: string;
    readonly runId: string;
    readonly event: string;
    readonly data: unknown;
  }): void {
    if (!this.onEmit) return;
    void Promise.resolve(this.onEmit(info)).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : 'emit fan-out failed';
      process.stderr.write(`specHost onEmit: ${message}\n`);
    });
  }

  instanceValue(name: string): string | undefined {
    return this.instanceEnvironment.get(name);
  }

  setInstanceEnv(name: string, value: string): void {
    this.instanceEnvironment.set(name, value);
  }

  createThread(input: CreateThreadInput): HostThread {
    const thread = new HostThread(this, input);
    this.threads.set(thread.threadId, thread);
    return thread;
  }

  getThread(threadId: string): HostThread | null {
    return this.threads.get(threadId) ?? null;
  }

  requireThread(threadId: string): HostThread {
    const thread = this.getThread(threadId);
    if (!thread) throw new Error(`thread ${threadId} not found`);
    return thread;
  }

  spawnImplicitChild(parentId: string, input: {
    agent: string;
    relationship: string;
    description?: string;
    scopedEnv?: Readonly<Record<string, string>>;
    executionMode?: ExecutionMode;
    modelDefinition?: VertexModelDefinitionId;
  }): HostThread {
    const parent = this.requireThread(parentId);
    const child = this.createThread({
      agentId: input.agent,
      parent,
      parentCommunication: 'implicit',
      sideBHuman: false,
      scopedEnv: input.scopedEnv,
      runId: parent.runId,
      executionMode: input.executionMode ?? parent.executionMode,
      modelDefinition: input.modelDefinition ?? parent.modelDefinition,
      maxSessionTurns: 6,
    });
    parent.children.push({
      reference: child.threadId,
      relationship: input.relationship,
      name: input.agent,
      description: input.description ?? input.agent,
      status: 'running',
      parentCommunication: 'implicit',
      createdAt: nowMicros(),
    });
    return child;
  }

  settleImplicitChild(child: HostThread, reason: string): void {
    const parent = child.parentThread;
    if (!parent || child.parentCommunication !== 'implicit') return;
    const entry = parent.children.find((item) => item.reference === child.threadId);
    if (handoffForReason(reason) === 'HANDOFF_FAILED') {
      if (entry) entry.status = 'failed';
      parent.remember(`handoff:${child.threadId}`, 'HANDOFF_FAILED');
      return;
    }
    if (entry) entry.status = reason === 'step_error' ? 'failed' : 'idle';
    if (reason === 'session_stop' && child.finding !== undefined) {
      parent.enqueueImplicit(JSON.stringify(child.finding), child.threadId);
    }
  }

  runPromptLoop(threadId: string, config: PromptLoopConfig): Promise<{ reason: string }> {
    return this.requireThread(threadId).runPrompt(config);
  }

  stop(threadId: string): void {
    this.transport.abortRegistry.abort({ threadId });
    this.getThread(threadId)?.markAborted();
  }

  acceptHumanMessage(
    threadId: string,
    input: { content: string; metadata?: Record<string, unknown> },
  ): Promise<Message> {
    return this.requireThread(threadId).acceptHumanMessage(input);
  }
}

export class HostThread implements ThreadState {
  readonly threadId: string;
  readonly agentId: string;
  readonly userId: string | null;
  readonly createdAt: number;
  readonly children: SubagentRegistryEntry[] = [];
  readonly runId: string;
  readonly executionMode: ExecutionMode;
  readonly modelDefinition: VertexModelDefinitionId;
  readonly parentThread: HostThread | null;
  readonly parentCommunication: 'implicit' | 'explicit' | null;
  readonly sideBHuman: boolean;
  readonly maxSessionTurns: number;
  finding: unknown;
  sessionTurns = 0;
  private terminatedAt: number | null = null;
  private readonly args: Record<string, unknown>;
  private readonly messages: Message[] = [];
  private readonly queued: QueueMessageInput[] = [];
  private readonly toolQueue: Array<{ id: string; name: string; args: Record<string, unknown> }> = [];
  private readonly envMap = new Map<string, string>();
  private readonly envTypes = new Map<string, EnvValueType>();
  private readonly kv = new Map<string, unknown>();
  private readonly userKv = new Map<string, unknown>();
  private readonly files = new Map<string, FsNode>();
  private readonly effects: ScheduledEffect[] = [];
  private readonly emitted: Array<{ event: string; data: unknown }> = [];
  private lock: Promise<void> = Promise.resolve();
  private runState: ThreadStatus['state'] = 'idle';
  private reason: string | null = null;
  private since: number;
  private pendingReason: string | null = null;
  private pendingMalformed = 0;
  private pendingOutOfScope = 0;
  private executionState: ExecutionState | null = null;
  private readonly host: SpecHost;
  readonly context: Record<string, unknown> = {};
  readonly skills: SkillsNamespace = {
    list: async () => [],
    get: async () => null,
    readFile: async () => null,
    install: () => notImplemented('skills.install'),
    setEnabled: async () => false,
    remove: async () => false,
  };

  constructor(host: SpecHost, input: CreateThreadInput) {
    this.host = host;
    this.threadId = input.id ?? randomUUID();
    this.agentId = input.agentId;
    this.userId = input.userId ?? null;
    this.createdAt = nowMicros();
    this.since = this.createdAt;
    this.runId = input.runId ?? this.threadId;
    this.executionMode = input.executionMode ?? 'small';
    this.modelDefinition = input.modelDefinition ?? 'vertex_mistral_small_us';
    this.parentThread = input.parent ?? null;
    this.parentCommunication = input.parentCommunication ?? null;
    this.sideBHuman = input.sideBHuman ?? true;
    this.maxSessionTurns = input.maxSessionTurns ?? 20;
    this.args = { ...(input.arguments ?? {}) };
    for (const [key, value] of Object.entries(input.scopedEnv ?? {})) this.envMap.set(key, value);
  }

  get arguments(): Record<string, unknown> {
    return this.args;
  }

  get terminated(): number | null {
    return this.terminatedAt;
  }

  get execution(): ExecutionState | null {
    return this.executionState;
  }

  get _notPackableRuntimeContext(): Record<string, unknown> {
    return { specVersion: SPEC_VERSION, transport: this.host.transport };
  }

  async mutex<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.lock;
    let release = () => {};
    this.lock = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  remember(key: string, value: unknown): void {
    this.kv.set(key, value);
  }

  enqueueImplicit(content: string, childThreadId: string): void {
    this.queued.push({
      role: 'user',
      content,
      silent: true,
      metadata: { llm_tokens: 0, parentCommunication: 'implicit', child_thread_id: childThreadId },
    });
  }

  markAborted(): void {
    this.pendingReason = 'aborted_by_user';
    this.executionState?.stop();
    this.finishRun('idle', 'aborted_by_user');
  }

  acceptHumanMessage(input: { content: string; metadata?: Record<string, unknown> }): Promise<Message> {
    const message = this.appendMessage('user', input.content, { metadata: input.metadata });
    if (this.reason === 'awaiting_human') this.finishRun('idle', 'human_message');
    return Promise.resolve(message);
  }

  parkAwaitingHuman(): void {
    this.finishRun('idle', 'awaiting_human');
  }

  finishRun(state: ThreadStatus['state'], reason: string | null): void {
    this.runState = state;
    this.reason = reason;
    this.since = nowMicros();
  }

  async runPrompt(config: PromptLoopConfig): Promise<{ reason: string }> {
    return this.mutex(async () => {
      this.sessionTurns += 1;
      if (this.sessionTurns > this.maxSessionTurns) {
        this.finishRun('idle', 'max_total_steps');
        return { reason: 'max_total_steps' };
      }
      const controller = new AbortController();
      const unregister = this.host.transport.abortRegistry.register(
        { runId: this.runId, threadId: this.threadId },
        controller,
      );
      const exec = this.beginExecution(config.name, controller.signal);
      this.finishRun('running', null);
      let reason = 'max_side_steps';
      try {
        while (exec.stepCount < config.maxSteps) {
          if (controller.signal.aborted) {
            reason = 'aborted_by_user';
            break;
          }
          if (exec.stopped) {
            reason = this.pendingReason ?? 'stopped';
            break;
          }
          exec.stepCount += 1;
          exec.sideAStepCount += 1;
          this.drainQueue();
          await this.drainQueuedTools(config);
          let system = interpolate(config.systemPrompt, this.args, this.envMap);
          for (const hook of config.hooks ?? []) {
            if (hook.hook === 'after_system_message') system = await hook.run(this, system);
          }
          let history = this.messages.map((message) => ({ ...message }));
          for (const hook of config.hooks ?? []) {
            if (hook.hook === 'filter_messages') history = await hook.run(this, history);
          }
          let providerMessages = toProviderMessages(history);
          for (const hook of config.hooks ?? []) {
            if (hook.hook === 'prefilter_llm_history') providerMessages = await hook.run(this, providerMessages);
          }
          if (providerMessages[0]?.role !== 'system') {
            providerMessages = [{ role: 'system', content: system }, ...providerMessages];
          }
          const instance = config.model({
            apiKey: 'adc',
            [VERTEX_IMPLEMENTATION_CONFIG_KEY]: this.host.transport,
          });
          let response: ProviderResponse;
          try {
            response = await instance.generate({
              model: config.model.vertex.vertexModel,
              messages: providerMessages,
              tools: config.tools.map(toolToProvider),
              parallelToolCalls: false,
              temperature: 0,
              signal: controller.signal,
              user: this.threadId,
              providerOptions: {
                runId: this.runId,
                threadId: this.threadId,
                relationship: typeof this.context['goldenRelationship'] === 'string'
                  ? this.context['goldenRelationship']
                  : undefined,
              },
            });
          } catch (error) {
            if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
              reason = 'aborted_by_user';
              break;
            }
            reason = 'step_error';
            throw error;
          }
          this.appendAssistant(response);
          const split = tokenBreakdown({
            promptTokens: response.usage.promptTokens,
            cachedTokens: response.usage.cachedTokens,
            completionTokens: response.usage.completionTokens,
            reasoningTokens: response.usage.reasoningTokens,
          });
          const malformed = Number(response.metadata?.['malformed_tool_calls'] ?? 0);
          if (Number.isFinite(malformed)) this.pendingMalformed += malformed;
          const region = typeof response.metadata?.['region'] === 'string'
            ? response.metadata['region']
            : config.model.vertex.location;
          const recorded = await this.host.telemetry.record({
            run_id: this.runId,
            thread_id: this.threadId,
            execution_mode: this.executionMode,
            model: config.model.vertex.vertexModel,
            model_definition: config.model.vertex.id,
            call_kind: config.callKind ?? (this.parentThread ? 'specialist_step' : 'parent_step'),
            region,
            uncached_input_tokens: split.uncached_input_tokens,
            cached_input_tokens: split.cached_input_tokens,
            visible_output_tokens: split.visible_output_tokens,
            reasoning_tokens: split.reasoning_tokens,
            malformed_tool_calls: this.pendingMalformed,
            out_of_scope_tool_attempts: this.pendingOutOfScope,
          });
          this.pendingMalformed = 0;
          this.pendingOutOfScope = 0;
          if (recorded.ceiling === 'COST_CEILING_BREACHED') {
            reason = 'COST_CEILING_BREACHED';
            break;
          }
          const calls = response.toolCalls ?? [];
          if (calls.length === 0) {
            if (config.stopOnResponse) {
              reason = 'stop_on_response';
              break;
            }
            continue;
          }
          let stop = false;
          for (const call of calls) {
            const outcome = await this.executeToolCall(call, config);
            if (outcome === 'continue') continue;
            reason = outcome;
            stop = true;
            break;
          }
          if (stop) break;
        }
      } finally {
        unregister();
        this.executionState = null;
        const failed = reason === 'step_error' || reason === 'COST_CEILING_BREACHED';
        this.finishRun(failed ? 'failed' : 'idle', reason);
        if (reason === 'max_side_steps') this.host.telemetry.noteQuality(this.runId, { step_cap_hits: 1 });
        this.host.settleImplicitChild(this, reason);
      }
      return { reason };
    });
  }

  private beginExecution(promptName: string, abortSignal: AbortSignal): MutableExecution {
    const exec: MutableExecution = {
      flowId: randomUUID(),
      currentSide: 'a',
      stepCount: 0,
      sideAStepCount: 0,
      sideBStepCount: 0,
      stopped: false,
      messageHistory: this.messages,
      abortSignal,
      promptPath: [promptName],
      forceTurn: (side) => {
        exec.currentSide = side;
        if (side === 'b' && this.sideBHuman) {
          exec.stopped = true;
          this.pendingReason = 'awaiting_human';
        }
      },
      stop: () => {
        exec.stopped = true;
        exec.stoppedBy = exec.currentSide;
      },
    };
    this.executionState = exec;
    return exec;
  }

  private drainQueue(): void {
    const queued = this.queued.splice(0);
    for (const item of queued) {
      this.appendMessage(item.role, item.content, {
        silent: item.silent,
        metadata: { ...(item.metadata ?? {}), queued: false },
      });
    }
  }

  private async drainQueuedTools(config: PromptLoopConfig): Promise<void> {
    const queued = this.toolQueue.splice(0);
    for (const item of queued) {
      await this.executeToolCall({ id: item.id, name: item.name, arguments: item.args }, config);
    }
  }

  private async executeToolCall(
    call: ProviderToolCallPart,
    config: PromptLoopConfig,
  ): Promise<'continue' | 'session_stop' | 'stop_tool'> {
    const progress = typeof call.arguments['intent'] === 'string' ? call.arguments['intent'] : undefined;
    for (const hook of config.hooks ?? []) {
      if (hook.hook === 'tool_call_started') await hook.run(this, call, progress);
    }
    const tool = config.tools.find((item) => item.name === call.name);
    if (!tool) {
      if (call.name.startsWith('mcp:')) {
        const mcpResult = await this.host.mcpBridge.invoke(
          call.name,
          call.arguments,
          this.host.parentProcessEnv,
        );
        const text = await this.storeToolText(call, mcpResult, 'success', config);
        for (const hook of config.hooks ?? []) {
          if (hook.hook === 'tool_call_done') await hook.run(this, call, text);
        }
        return 'continue';
      }
      this.pendingOutOfScope += 1;
      const text = await this.storeToolText(call, `out of scope tool ${call.name}`, 'error', config);
      for (const hook of config.hooks ?? []) {
        if (hook.hook === 'tool_call_done') await hook.run(this, call, text);
      }
      return 'continue';
    }
    let args = call.arguments;
    if (tool.schema) {
      try {
        const parsed = tool.schema.parse(call.arguments);
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
          args = parsed as Record<string, unknown>;
        }
      } catch (error) {
        const text = await this.storeToolText(
          call,
          error instanceof Error ? error.message : 'invalid arguments',
          'error',
          config,
        );
        for (const hook of config.hooks ?? []) {
          if (hook.hook === 'tool_call_done') await hook.run(this, call, text);
        }
        return 'continue';
      }
    }
    if (config.sessionStop?.name === call.name) {
      this.finding = args[config.sessionStop.messageProperty] ?? args;
    }
    let text: string;
    try {
      const result = await tool.execute(this, args);
      text = typeof result === 'string' ? result : JSON.stringify(result ?? null);
    } catch (error) {
      text = await this.storeToolText(
        call,
        error instanceof Error ? error.message : 'tool failed',
        'error',
        config,
      );
      for (const hook of config.hooks ?? []) {
        if (hook.hook === 'tool_call_done') await hook.run(this, call, text);
      }
      return 'continue';
    }
    text = await this.storeToolText(call, text, 'success', config);
    for (const hook of config.hooks ?? []) {
      if (hook.hook === 'tool_call_done') await hook.run(this, call, text);
    }
    if (config.sessionStop?.name === call.name) return 'session_stop';
    if (call.name === 'stop') return 'stop_tool';
    return 'continue';
  }

  private async storeToolText(
    call: ProviderToolCallPart,
    content: string,
    status: 'success' | 'error',
    config: PromptLoopConfig,
  ): Promise<string> {
    let text = content;
    for (const hook of config.hooks ?? []) {
      if (hook.hook === 'before_store_tool_result') text = await hook.run(this, call, text);
    }
    this.appendMessage('tool', text, { name: call.name, toolCallId: call.id, toolStatus: status });
    return text;
  }

  private appendAssistant(response: ProviderResponse): Message {
    return this.appendMessage('assistant', response.content, {
      toolCalls: response.toolCalls,
      reasoning: response.reasoning,
      reasoningDetails: response.reasoningDetails,
    });
  }

  private appendMessage(role: Message['role'], content: string | null, extra: {
    silent?: boolean;
    metadata?: Record<string, unknown>;
    name?: string;
    toolCallId?: string;
    toolStatus?: 'success' | 'error';
    toolCalls?: ProviderToolCallPart[];
    reasoning?: string | null;
    reasoningDetails?: ProviderResponse['reasoningDetails'];
  } = {}): Message {
    const message: Message = {
      id: randomUUID(),
      role,
      content,
      created_at: nowMicros(),
      depth: 0,
      silent: extra.silent ?? false,
      metadata: extra.metadata,
      name: extra.name,
      tool_call_id: extra.toolCallId,
      tool_status: extra.toolStatus,
      tool_calls: extra.toolCalls ? JSON.stringify(extra.toolCalls) : null,
      reasoning_content: extra.reasoning ?? null,
      reasoning_details: extra.reasoningDetails ? JSON.stringify(extra.reasoningDetails) : null,
      status: 'completed',
    };
    this.messages.push(message);
    return message;
  }

  async getMessages(options: GetMessagesOptions = {}): Promise<MessagesResult> {
    let rows = this.messages.slice();
    if (!options.includeSilent) rows = rows.filter((message) => !message.silent);
    const maxDepth = options.maxDepth;
    if (maxDepth !== undefined) rows = rows.filter((message) => (message.depth ?? 0) <= maxDepth);
    if (options.order === 'desc') rows.reverse();
    const offset = options.offset ?? 0;
    const limit = options.limit ?? rows.length;
    return {
      messages: rows.slice(offset, offset + limit),
      total: rows.length,
      hasMore: offset + limit < rows.length,
    };
  }

  async getMessage(messageId: string): Promise<Message | null> {
    return this.messages.find((message) => message.id === messageId) ?? null;
  }

  async injectMessage(message: InjectMessageInput): Promise<Message> {
    return this.appendMessage(message.role, message.content, { silent: message.silent, metadata: message.metadata });
  }

  async updateMessage(messageId: string, updates: MessageUpdates): Promise<Message> {
    const message = this.messages.find((item) => item.id === messageId);
    if (!message) throw new Error(`message ${messageId} not found`);
    if (updates.content !== undefined) message.content = updates.content;
    if (updates.metadata) message.metadata = { ...(message.metadata ?? {}), ...updates.metadata };
    return message;
  }

  async deleteMessage(messageId: string): Promise<boolean> {
    const index = this.messages.findIndex((message) => message.id === messageId);
    if (index < 0) return false;
    this.messages.splice(index, 1);
    return true;
  }

  async queueMessage(message: QueueMessageInput): Promise<void> {
    this.queued.push({ ...message, metadata: { ...(message.metadata ?? {}), queued: true } });
  }

  async loadModel<T = unknown>(name: string): Promise<T> {
    const model = this.host.package.models?.[name];
    if (model === undefined) notImplemented(`loadModel:${name}`);
    return model as T;
  }

  async loadPrompt<T = unknown>(name: string): Promise<T> {
    const prompt = this.host.package.prompts?.[name];
    if (prompt === undefined) notImplemented(`loadPrompt:${name}`);
    return prompt as T;
  }

  async loadAgent<T = unknown>(name: string): Promise<T> {
    const agent = this.host.package.agents?.[name];
    if (agent === undefined) notImplemented(`loadAgent:${name}`);
    return agent as T;
  }

  getPromptNames(): string[] {
    return Object.keys(this.host.package.prompts ?? {});
  }

  getAgentNames(): string[] {
    return Object.keys(this.host.package.agents ?? {});
  }

  getModelNames(): string[] {
    return Object.keys(this.host.package.models ?? {});
  }

  async getChildThread(referenceId: string): Promise<ThreadState | null> {
    const child = this.host.getThread(referenceId);
    if (!child || child.parentThread !== this) return null;
    return child;
  }

  async getParentThread(): Promise<ThreadState | null> {
    return this.parentThread;
  }

  async env(propertyName: string): Promise<string> {
    const local = this.envMap.get(propertyName);
    if (local !== undefined) return local;
    const instance = await this.instanceEnv(propertyName);
    if (instance !== undefined) return instance;
    throw new Error(`env ${propertyName} is not set`);
  }

  async instanceEnv(propertyName: string): Promise<string | undefined> {
    return this.host.instanceValue(propertyName);
  }

  async envType(propertyName: string): Promise<EnvValueType> {
    return this.envTypes.get(propertyName) ?? 'secret';
  }

  async setEnv(propertyName: string, value: string, options?: SetEnvOptions): Promise<void> {
    const existing = this.envTypes.get(propertyName);
    this.envMap.set(propertyName, value);
    this.envTypes.set(propertyName, options?.type ?? existing ?? 'secret');
  }

  async notifyParent(content: string): Promise<void> {
    this.parentThread?.enqueueImplicit(content, this.threadId);
  }

  async setStatus(status: string): Promise<void> {
    const entry = this.parentThread?.children.find((item) => item.reference === this.threadId);
    if (entry) entry.status = status;
  }

  async stopSession(options?: StopSessionOptions): Promise<void> {
    if (options?.notifyParent) await this.notifyParent(options.notifyParent);
    if (options?.status) await this.setStatus(options.status);
    this.finishRun('idle', 'stop');
  }

  queueTool(toolName: string, args: Record<string, unknown>): void {
    this.toolQueue.push({ id: randomUUID(), name: toolName, args });
  }

  async invokeTool(toolName: string, args: Record<string, unknown>): Promise<ToolResult> {
    if (toolName === 'subagent_create') {
      return this.createSubagent(args);
    }
    const tool = this.host.package.tools?.[toolName];
    if (!tool) {
      this.pendingOutOfScope += 1;
      return { status: 'error', error: `out of scope tool ${toolName}`, error_code: 'out_of_scope' };
    }
    try {
      const parsed = tool.schema ? tool.schema.parse(args) : args;
      const record = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : args;
      const result = await tool.execute(this, record);
      return { status: 'success', result: typeof result === 'string' ? result : JSON.stringify(result ?? null) };
    } catch (error) {
      return { status: 'error', error: error instanceof Error ? error.message : 'tool failed' };
    }
  }

  private async createSubagent(args: Record<string, unknown>): Promise<ToolResult> {
    const agent = typeof args['agent'] === 'string' ? args['agent'] : '';
    const relationship = typeof args['relationship'] === 'string' ? args['relationship'] : '';
    if (!agent || !relationship) {
      return { status: 'error', error: 'subagent_create requires agent and relationship' };
    }
    const childArgs = typeof args['arguments'] === 'object' && args['arguments'] !== null
      && !Array.isArray(args['arguments'])
      ? args['arguments'] as Record<string, unknown>
      : {};
    const mergedArgs = { ...this.args, ...childArgs };
    const child = this.host.spawnImplicitChild(this.threadId, {
      agent,
      relationship,
      executionMode: this.executionMode,
      modelDefinition: this.modelDefinition,
    });
    const packSlice = normalizePackSlice(mergedArgs['pack_slice'] ?? this.args['pack_slice']);
    const contextCapsule = normalizeContextCapsule(this, mergedArgs);
    Object.assign(child.arguments, {
      alert_summary: mergedArgs['alert_summary'],
      service_name: mergedArgs['service_name'],
      context_capsule: contextCapsule,
      pack_slice: packSlice,
    });
    child.context['goldenRelationship'] = relationship;

    const packaged = this.host.package.agents?.[agent];
    const packedFinding = (packSlice.specialistFindings as Record<string, unknown> | undefined)?.[relationship];
    if (packedFinding) {
      child.finding = SpecialistFindingSchema.parse(packedFinding);
      const modelDefinition: VertexModelDefinitionId = this.executionMode === 'hybrid'
        ? 'vertex_mistral_small_eu'
        : this.executionMode === 'frontier'
          ? 'vertex_gemini_pro'
          : 'vertex_mistral_small_us';
      await this.host.telemetry.record({
        run_id: this.runId,
        thread_id: child.threadId,
        execution_mode: this.executionMode,
        model: this.executionMode === 'frontier' ? 'gemini-3.1-pro-preview' : 'mistral-small-2503',
        model_definition: modelDefinition,
        call_kind: 'specialist_step',
        region: modelDefinition === 'vertex_mistral_small_eu' ? 'europe-west4' : 'us-central1',
        uncached_input_tokens: 0,
        cached_input_tokens: 0,
        visible_output_tokens: 0,
        reasoning_tokens: 0,
        ttft_ms: 0,
        total_llm_ms: 0,
      });
      this.host.settleImplicitChild(child, 'session_stop');
      child.finishRun('idle', 'session_stop');
    } else if (packaged?.prompt) {
      const outcome = await child.runPrompt(packaged.prompt);
      this.host.settleImplicitChild(child, outcome.reason);
    } else {
      const finding = cannedFindingFor(relationship);
      child.finding = finding;
      const model = this.executionMode === 'frontier'
        ? 'gemini-3.1-pro-preview'
        : 'mistral-small-2503';
      const modelDefinition: VertexModelDefinitionId = this.executionMode === 'hybrid'
        ? 'vertex_mistral_small_eu'
        : this.executionMode === 'frontier'
          ? 'vertex_gemini_pro'
          : 'vertex_mistral_small_us';
      await this.host.telemetry.record({
        run_id: this.runId,
        thread_id: child.threadId,
        execution_mode: this.executionMode,
        model,
        model_definition: modelDefinition,
        call_kind: 'specialist_step',
        region: modelDefinition === 'vertex_mistral_small_eu' ? 'europe-west4' : 'us-central1',
        uncached_input_tokens: this.executionMode === 'frontier' ? 1800 : 1200,
        cached_input_tokens: this.executionMode === 'hybrid' ? 400 : 200,
        visible_output_tokens: 90,
        reasoning_tokens: this.executionMode === 'frontier' ? 220 : 0,
        ttft_ms: 40,
        total_llm_ms: this.executionMode === 'frontier' ? 420 : 180,
      });
      this.host.settleImplicitChild(child, 'session_stop');
      child.finishRun('idle', 'session_stop');
    }
    return {
      status: 'success',
      result: JSON.stringify({ thread_id: child.threadId, relationship, agent }),
    };
  }

  async scheduleEffect(name: string, args: Record<string, unknown>, delay?: number): Promise<string> {
    const id = randomUUID();
    const createdAt = nowMicros();
    this.effects.push({
      id,
      name,
      args,
      createdAt,
      scheduledAt: createdAt + (delay ?? 0) * 1000,
    });
    return id;
  }

  async getScheduledEffects(name?: string): Promise<ScheduledEffect[]> {
    return this.effects.filter((effect) => name === undefined || effect.name === name);
  }

  async removeScheduledEffect(id: string): Promise<boolean> {
    const index = this.effects.findIndex((effect) => effect.id === id);
    if (index < 0) return false;
    this.effects.splice(index, 1);
    return true;
  }

  async runAgent(agentName: string): Promise<void> {
    const agent = this.host.package.agents?.[agentName];
    if (!agent) notImplemented(`runAgent:${agentName}`);
    if (agent.handler) {
      const handler = this.host.package.handlers?.[agent.handler];
      if (!handler) notImplemented(`handler:${agent.handler}`);
      await handler(this);
      await this.drainImplicitHandlerTurns(handler);
      return;
    }
    if (agent.prompt) await this.runPrompt(agent.prompt);
  }

  private async drainImplicitHandlerTurns(handler: SpecHandler): Promise<void> {
    let guard = 0;
    while (this.queued.length > 0 && guard < 32) {
      guard += 1;
      const next = this.queued.shift();
      if (!next) break;
      const message = this.appendMessage(next.role ?? 'user', next.content ?? null, {
        silent: next.silent ?? true,
        metadata: next.metadata,
      });
      await handler(this, message);
    }
  }

  async terminate(): Promise<void> {
    this.terminatedAt = nowMicros();
    await this.setStatus('terminated');
    this.finishRun('idle', 'terminated');
  }

  emit(event: string, data: unknown): void {
    this.emitted.push({ event, data });
    this.host.publishEmit({
      threadId: this.threadId,
      runId: this.runId,
      event,
      data,
    });
  }

  async getValue<T = unknown>(key: string): Promise<T | null> {
    if (!this.kv.has(key)) return null;
    return this.kv.get(key) as T;
  }

  async setValue(key: string, value: unknown): Promise<void> {
    if (value === null || value === undefined) {
      this.kv.delete(key);
      return;
    }
    this.kv.set(key, value);
  }

  async getUserValue<T = unknown>(key: string): Promise<T | null> {
    if (!this.userKv.has(key)) return null;
    return this.userKv.get(key) as T;
  }

  async setUserValue(key: string, value: unknown): Promise<void> {
    if (!this.userId) throw new Error('thread has no user');
    if (value === null || value === undefined) {
      this.userKv.delete(key);
      return;
    }
    this.userKv.set(key, value);
  }

  async listUserValues(options?: { prefix?: string | null; limit?: number; offset?: number }): Promise<{
    entries: Array<{ key: string; value: unknown; updated_at: number }>;
    total: number;
  }> {
    if (!this.userId) return { entries: [], total: 0 };
    const prefix = options?.prefix ?? '';
    const all = [...this.userKv.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, value]) => ({ key, value, updated_at: this.createdAt }));
    const offset = options?.offset ?? 0;
    const limit = options?.limit ?? 100;
    return { entries: all.slice(offset, offset + limit), total: all.length };
  }

  async user(): Promise<null> {
    return null;
  }

  async writeFile(
    path: string,
    data: ArrayBuffer | string,
    mimeType: string,
    options?: WriteFileOptions,
  ): Promise<FileRecord> {
    const cleaned = cleanPath(path);
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
    const node: FsNode = {
      path: cleaned,
      name: cleaned.split('/').at(-1) ?? cleaned,
      mimeType,
      isDirectory: false,
      data: bytes,
    };
    this.files.set(cleaned, node);
    return this.toRecord(node, options);
  }

  async readFile(path: string): Promise<ArrayBuffer | null> {
    const node = this.files.get(cleanPath(path));
    if (!node || node.isDirectory) return null;
    return new Uint8Array(node.data).buffer;
  }

  async readFileStream(path: string, options?: ReadFileStreamOptions): Promise<AsyncIterable<FileChunk> | null> {
    if (options?.signal?.aborted) return null;
    const data = await this.readFile(path);
    if (!data) return null;
    const bytes = new Uint8Array(data);
    return (async function* stream() {
      yield { data: bytes, index: 0, totalChunks: 1, isLast: true };
    })();
  }

  async statFile(path: string): Promise<FileRecord | null> {
    const node = this.files.get(cleanPath(path));
    return node ? this.toRecord(node) : null;
  }

  async readdirFile(path: string): Promise<ReaddirResult> {
    const prefix = cleanPath(path);
    const entries: FileRecord[] = [];
    for (const node of this.files.values()) {
      if (node.path === prefix) continue;
      const parent = node.path.split('/').slice(0, -1).join('/');
      if (parent === prefix) entries.push(this.toRecord(node));
    }
    return { entries };
  }

  async unlinkFile(path: string): Promise<void> {
    this.files.delete(cleanPath(path));
  }

  async mkdirFile(path: string): Promise<FileRecord> {
    const cleaned = cleanPath(path);
    const node: FsNode = {
      path: cleaned,
      name: cleaned.split('/').at(-1) ?? cleaned,
      mimeType: 'inode/directory',
      isDirectory: true,
      data: new Uint8Array(),
    };
    this.files.set(cleaned, node);
    return this.toRecord(node);
  }

  async rmdirFile(path: string): Promise<void> {
    const prefix = cleanPath(path);
    for (const key of [...this.files.keys()]) {
      if (key === prefix || key.startsWith(`${prefix}/`)) this.files.delete(key);
    }
  }

  async moveFile(sourcePath: string, destinationPath: string): Promise<FileRecord> {
    const source = this.files.get(cleanPath(sourcePath));
    if (!source) throw new Error(`file ${sourcePath} not found`);
    this.files.delete(source.path);
    source.path = cleanPath(destinationPath);
    source.name = source.path.split('/').at(-1) ?? source.path;
    this.files.set(source.path, source);
    return this.toRecord(source);
  }

  async renameFile(path: string, newName: string): Promise<FileRecord> {
    const cleaned = cleanPath(path);
    const parent = cleaned.split('/').slice(0, -1).join('/');
    return this.moveFile(cleaned, parent ? `${parent}/${newName}` : newName);
  }

  async getFileStats(): Promise<FileStats> {
    let fileCount = 0;
    let directoryCount = 0;
    let totalSize = 0;
    for (const node of this.files.values()) {
      if (node.isDirectory) directoryCount += 1;
      else {
        fileCount += 1;
        totalSize += node.data.byteLength;
      }
    }
    return { fileCount, directoryCount, totalSize };
  }

  async grepFiles(pattern: string): Promise<GrepResult[]> {
    let regex: RegExp;
    try {
      regex = new RegExp(pattern);
    } catch {
      regex = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    }
    const results: GrepResult[] = [];
    for (const node of this.files.values()) {
      if (node.isDirectory) continue;
      const lines = new TextDecoder().decode(node.data).split('\n');
      const matches = lines.flatMap((content, index) => (regex.test(content) ? [{ line: index + 1, content }] : []));
      if (matches.length > 0) results.push({ path: node.path, matches });
    }
    return results;
  }

  async findFiles(pattern: string): Promise<FindResult> {
    const paths: string[] = [];
    for (const node of this.files.keys()) {
      if (!pattern.includes('*')) {
        if (node.includes(pattern)) paths.push(node);
        continue;
      }
      const expression = new RegExp(`^${pattern.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
      if (expression.test(node)) paths.push(node);
    }
    return { paths };
  }

  async getFileThumbnail(_path: string): Promise<ArrayBuffer | null> {
    return null;
  }

  async status(): Promise<ThreadStatus> {
    return { state: this.runState, since: this.since, reason: this.reason };
  }

  async decide<const Q extends DecisionQuestions>(options: DecideOptions<Q>): Promise<DecisionResult<Q>> {
    const provider = options.provider({
      apiKey: 'adc',
      [VERTEX_IMPLEMENTATION_CONFIG_KEY]: this.host.transport,
    });
    const result = await provider.decide({
      model: options.model,
      context: options.context,
      questions: options.questions,
      signal: options.signal,
    });
    const vertex = 'vertex' in options.provider
      ? (options.provider as { vertex?: { id?: VertexModelDefinitionId; location?: string } }).vertex
      : undefined;
    const split = tokenBreakdown({
      promptTokens: result.usage.promptTokens,
      cachedTokens: result.usage.cachedTokens,
      completionTokens: result.usage.completionTokens,
      reasoningTokens: result.usage.reasoningTokens,
    });
    await this.host.telemetry.record({
      run_id: this.runId,
      thread_id: this.threadId,
      execution_mode: this.executionMode,
      model: result.model,
      model_definition: vertex?.id ?? this.modelDefinition,
      call_kind: 'decide',
      region: vertex?.location ?? 'global',
      uncached_input_tokens: split.uncached_input_tokens,
      cached_input_tokens: split.cached_input_tokens,
      visible_output_tokens: split.visible_output_tokens,
      reasoning_tokens: split.reasoning_tokens,
      probability_source: 'structured_rubric',
      logprobs_available: false,
    });
    return result;
  }

  runCode(_source: string, _options?: CodeExecutionOptions): CodeExecution {
    const result: CodeExecutionResult = {
      status: 'error',
      reports: [],
      logs: [],
      error: {
        name: 'NotImplemented',
        message: '501 Not Implemented: state.runCode is outside this runtime',
      },
      durationMs: 0,
    };
    return {
      running: false,
      reports: [],
      terminate() {},
      then: (onFulfilled, onRejected) => Promise.resolve(result).then(onFulfilled, onRejected),
    };
  }

  private toRecord(node: FsNode, options?: WriteFileOptions): FileRecord {
    return {
      path: node.path,
      name: node.name,
      mimeType: node.mimeType,
      storage: 'memory',
      size: node.data.byteLength,
      isDirectory: node.isDirectory,
      metadata: options?.metadata,
      width: options?.width,
      height: options?.height,
    };
  }
}

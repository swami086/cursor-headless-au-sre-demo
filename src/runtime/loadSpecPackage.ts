import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { Message, PackedExports, PackedMeta, PackageSignature, ThreadState } from '@standardagents/spec';
import { isHandler } from '@standardagents/spec';

import {
  vertex_gemini_pro,
  vertex_mistral_small_eu,
  vertex_mistral_small_us,
} from '../contracts/providers.ts';
import type { VertexLlmFactory } from '../contracts/providers.ts';
import builtin from '../agent-pkg/index.ts';
import type { PromptLoopConfig, RuntimeHook, RuntimeTool, SpecPackage } from './specHost.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const BUILTIN_PACKAGE_ID = 'standardagent-sre-governed-loop';
const ENTRY_AGENTS = ['sre_loop_small', 'sre_loop_hybrid', 'sre_loop_frontier'] as const;

export interface LoadedSpecPackages {
  readonly packages: Array<{ readonly meta: PackedMeta; readonly signature: PackageSignature }>;
  readonly specPackage: SpecPackage;
}

function kickMessage(): Message {
  return {
    id: 'bootstrap',
    role: 'user',
    content: 'incident_received',
    created_at: Date.now() * 1000,
    depth: 0,
    silent: true,
    metadata: { bootstrap: true },
  };
}

function signatureFromMeta(meta: PackedMeta): PackageSignature {
  return {
    packageId: meta.packageId,
    version: meta.version,
    source: 'local',
    packedAt: meta.packedAt,
  };
}

function toolNameFromPromptRef(toolRef: unknown): string | null {
  if (typeof toolRef === 'string') return toolRef;
  if (typeof toolRef === 'object' && toolRef !== null && typeof (toolRef as { name?: unknown }).name === 'string') {
    return (toolRef as { name: string }).name;
  }
  return null;
}

function toRuntimeTool(name: string, definition: {
  description: string;
  args?: { parse: (input: unknown) => unknown };
  execute: (state: ThreadState, args: Record<string, unknown>) => Promise<unknown>;
}): RuntimeTool {
  return {
    name,
    description: definition.description,
    schema: definition.args ? { parse: (input: unknown) => definition.args!.parse(input) } : undefined,
    execute: async (state, args) => definition.execute(state, args),
  };
}

function promptSystemText(prompt: { prompt: unknown }): string {
  if (typeof prompt.prompt === 'string') return prompt.prompt;
  if (!Array.isArray(prompt.prompt)) return '';
  return prompt.prompt
    .map((part) => {
      if (typeof part !== 'object' || part === null) return '';
      const typed = part as { type?: string; content?: string; prompt?: string };
      if (typed.type === 'text') return typed.content ?? '';
      if (typed.type === 'include') return `{{${typed.prompt ?? ''}}}`;
      return '';
    })
    .join('\n');
}

function modelFactoryForPrompt(modelName: string): VertexLlmFactory {
  if (modelName === 'vertex_mistral_small_eu') return vertex_mistral_small_eu;
  if (modelName === 'vertex_gemini_pro') return vertex_gemini_pro;
  return vertex_mistral_small_us;
}

function hookToRuntime(definition: {
  hook: string;
  execute: (...args: unknown[]) => unknown;
}): RuntimeHook | null {
  if (definition.hook === 'filter_messages') {
    return {
      hook: 'filter_messages',
      run: async (state: ThreadState, messages: Message[]) => (
        definition.execute(state, messages) as Promise<Message[]>
      ),
    };
  }
  if (definition.hook === 'tool_call_started') {
    return {
      hook: 'tool_call_started',
      run: async (state, toolCall, progress) => {
        await definition.execute(state, toolCall, progress);
      },
    };
  }
  if (definition.hook === 'tool_call_done') {
    return {
      hook: 'tool_call_done',
      run: async (state, toolCall, resultText) => {
        await definition.execute(state, toolCall, { status: 'success', result: resultText });
      },
    };
  }
  if (definition.hook === 'before_store_tool_result') {
    return {
      hook: 'before_store_tool_result',
      run: async (state, toolCall, resultText) => {
        const updated = await definition.execute(state, toolCall, {
          status: 'success',
          result: resultText,
        }) as { result?: unknown };
        if (typeof updated?.result === 'string') return updated.result;
        return resultText;
      },
    };
  }
  return null;
}

function promptToLoopConfig(
  promptName: string,
  prompt: {
    model: string;
    prompt: unknown;
    tools?: readonly unknown[];
    hooks?: readonly string[];
  },
  tools: Record<string, RuntimeTool>,
  hooksById: Record<string, RuntimeHook>,
): PromptLoopConfig {
  const selectedTools = (prompt.tools ?? [])
    .map((toolRef) => toolNameFromPromptRef(toolRef))
    .filter((toolName): toolName is string => toolName !== null)
    .map((toolName) => tools[toolName])
    .filter((tool): tool is RuntimeTool => tool !== undefined);
  const hooks = (prompt.hooks ?? [])
    .map((hookId) => hooksById[hookId])
    .filter((hook): hook is RuntimeHook => hook !== undefined);
  return {
    name: promptName,
    model: modelFactoryForPrompt(prompt.model),
    systemPrompt: promptSystemText(prompt),
    maxSteps: 4,
    stopOnResponse: false,
    parallelToolCalls: false,
    sessionStop: { name: 'submit_finding', messageProperty: 'finding_json' },
    tools: selectedTools,
    hooks,
    callKind: 'specialist_step',
  };
}

async function mergeFromPackedExports(
  packed: PackedExports,
  signature: PackageSignature,
  agents: NonNullable<SpecPackage['agents']>,
  handlers: NonNullable<SpecPackage['handlers']>,
  tools: Record<string, RuntimeTool>,
  prompts: Record<string, unknown>,
  hooks: Record<string, unknown>,
  hooksById: Record<string, RuntimeHook>,
): Promise<void> {
  for (const [name, loader] of Object.entries(packed.tools ?? {})) {
    const definition = await loader();
    (definition as { __package?: PackageSignature }).__package = signature;
    tools[name] = toRuntimeTool(name, definition as {
      description: string;
      args?: { parse: (input: unknown) => unknown };
      execute: (state: ThreadState, args: Record<string, unknown>) => Promise<unknown>;
    });
  }

  for (const [name, loader] of Object.entries(packed.prompts ?? {})) {
    const definition = await loader();
    (definition as { __package?: PackageSignature }).__package = signature;
    prompts[name] = definition;
  }

  for (const [name, loader] of Object.entries(packed.hooks ?? {})) {
    const definition = await loader();
    (definition as { __package?: PackageSignature }).__package = signature;
    hooks[name] = definition;
    const runtime = hookToRuntime(definition as { hook: string; execute: (...args: unknown[]) => unknown });
    if (runtime) hooksById[name] = runtime;
  }

  if (packed.handlers.sre_stage_coordinator && packed.handlers.fail_closed_specialist_peer) {
    const coordinator = await packed.handlers.sre_stage_coordinator();
    const failClosed = await packed.handlers.fail_closed_specialist_peer();
    if (!isHandler(coordinator) || !isHandler(failClosed)) {
      throw new Error('agent-pkg handlers did not resolve to HandlerDefinition');
    }
    handlers.sre_stage_coordinator = async (state, message) => {
      await coordinator.execute(state, message ?? kickMessage());
    };
    handlers.fail_closed_specialist_peer = async (state, message) => {
      await failClosed.execute(state, message ?? kickMessage());
    };
  }

  for (const name of ENTRY_AGENTS) {
    if (packed.agents[name]) agents[name] = { handler: 'sre_stage_coordinator' };
  }

  for (const [agentName, loader] of Object.entries(packed.agents ?? {})) {
    if (ENTRY_AGENTS.includes(agentName as (typeof ENTRY_AGENTS)[number])) continue;
    const agentDef = await loader();
    (agentDef as { __package?: PackageSignature }).__package = signature;
    const promptName = typeof agentDef.sideA?.prompt === 'string' ? agentDef.sideA.prompt : undefined;
    const prompt = promptName ? prompts[promptName] : undefined;
    if (!promptName || !prompt || typeof prompt !== 'object') continue;
    agents[agentName] = {
      prompt: promptToLoopConfig(
        promptName,
        prompt as { model: string; prompt: unknown; tools?: readonly unknown[]; hooks?: readonly string[] },
        tools,
        hooksById,
      ),
      maxSessionTurns: agentDef.maxSessionTurns,
    };
  }
}

export async function loadSpecPackages(): Promise<LoadedSpecPackages> {
  const packages: Array<{ meta: PackedMeta; signature: PackageSignature }> = [];
  const agents: NonNullable<SpecPackage['agents']> = {};
  const handlers: NonNullable<SpecPackage['handlers']> = {};
  const tools: Record<string, RuntimeTool> = {};
  const prompts: Record<string, unknown> = {};
  const hooks: Record<string, unknown> = {};
  const hooksById: Record<string, RuntimeHook> = {};

  const builtinSignature = signatureFromMeta(builtin.__meta);
  packages.push({ meta: builtin.__meta, signature: builtinSignature });
  await mergeFromPackedExports(builtin, builtinSignature, agents, handlers, tools, prompts, hooks, hooksById);

  const packedRoot = join(ROOT, 'agents/packed');
  try {
    const entries = readdirSync(packedRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory());
    for (const entry of entries) {
      const indexPath = join(packedRoot, entry.name, 'index.ts');
      const loaded: { default: PackedExports } = await import(pathToFileURL(indexPath).href);
      const packed = loaded.default;
      const signature = signatureFromMeta(packed.__meta);
      packages.push({ meta: packed.__meta, signature });
      await mergeFromPackedExports(packed, signature, agents, handlers, tools, prompts, hooks, hooksById);
    }
  } catch {
    // optional plug-in directory may be absent in minimal checkouts
  }

  return {
    packages,
    specPackage: { agents, handlers, prompts, tools, hooks },
  };
}

/**
 * Resolve Ring 1 packed lazy loaders into the thin SpecHost package shape
 * (`agents[].handler` + callable handler wrappers).
 */
export async function loadSpecPackage(): Promise<SpecPackage> {
  const loaded = await loadSpecPackages();
  if (loaded.packages[0]?.meta.packageId !== BUILTIN_PACKAGE_ID) {
    throw new Error(`expected builtin package ${BUILTIN_PACKAGE_ID}`);
  }
  return loaded.specPackage;
}

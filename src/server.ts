import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ControlPlanePort, ReadOnlyContextGraphPort, TelemetrySinkPort } from './contracts/ports.ts';
import type { RuntimeStateStore } from './control-plane/runtimeStateStore.ts';
import { createHttpWsServer } from './runtime/httpWsServer.ts';
import { loadSpecPackage } from './runtime/loadSpecPackage.ts';
import { SpecHost } from './runtime/specHost.ts';
import { TelemetryCollector } from './runtime/telemetryCollector.ts';
import { createVertexTransport } from './runtime/providers/vertexTransport.ts';

interface StoreModule {
  createRuntimeStateStore?: () => Promise<unknown>;
  openRuntimeStateStore?: (opts?: unknown) => Promise<unknown>;
  RuntimeStateStore?: new () => unknown;
}

async function importOptional(relativeFile: string): Promise<Record<string, unknown> | null> {
  try {
    const loaded: unknown = await import(new URL(relativeFile, import.meta.url).href);
    if (typeof loaded !== 'object' || loaded === null) return null;
    return loaded as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function openStore(module: Record<string, unknown> | null): Promise<unknown | undefined> {
  if (!module) return undefined;
  const typed = module as StoreModule;
  const factory = typed.createRuntimeStateStore ?? typed.openRuntimeStateStore;
  try {
    if (typeof factory === 'function') return await factory();
    if (typeof typed.RuntimeStateStore === 'function') return new typed.RuntimeStateStore();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unavailable';
    process.stderr.write(`runtime state store unavailable: ${message}\n`);
  }
  return undefined;
}

async function openGraph(): Promise<ReadOnlyContextGraphPort | undefined> {
  const snapshotDir = process.env.CONTEXT_GRAPH_SNAPSHOT_DIR;
  if (snapshotDir) {
    const snapModule = await importOptional('./graph/duckdbSnapshotGraphRepository.ts');
    const factory = snapModule?.['createDuckDBSnapshotGraphRepository'];
    if (typeof factory === 'function') {
      try {
        return (factory as (opts: { snapshotDir: string }) => ReadOnlyContextGraphPort)({ snapshotDir });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'unavailable';
        process.stderr.write(`snapshot context graph unavailable: ${message}\n`);
      }
    }
  }
  const quackUrl = process.env.CONTEXT_GRAPH_QUACK_URL ?? process.env.QUACK_URL;
  if (!quackUrl) return undefined;
  const module = await importOptional('./graph/duckdbQuackGraphRepository.ts');
  const Ctor = module?.['DuckDBQuackGraphRepository'];
  if (typeof Ctor !== 'function') return undefined;
  try {
    return new (Ctor as new () => ReadOnlyContextGraphPort)();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unavailable';
    process.stderr.write(`context graph unavailable: ${message}\n`);
    return undefined;
  }
}

function isRuntimeStore(value: unknown): value is {
  reconcileExecutionLost?: () => Promise<unknown>;
  appendIncidentEvent: (event: unknown) => Promise<void>;
  listIncidentEvents: (runId: string) => Promise<readonly unknown[]>;
  getRedButtonState: () => Promise<unknown>;
  tripRedButton: (cmd: unknown) => Promise<unknown>;
  resetRedButton: (cmd: unknown) => Promise<unknown>;
  runAtomicActuationCheck: (req: unknown) => Promise<unknown>;
} {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record['appendIncidentEvent'] === 'function'
    && typeof record['getRedButtonState'] === 'function'
    && typeof record['tripRedButton'] === 'function'
    && typeof record['runAtomicActuationCheck'] === 'function';
}

async function main(): Promise<void> {
  const guard = await importOptional('./control-plane/credentialGuard.ts');
  const assertGuard = guard?.['assertZeroClusterCredentials'];
  if (typeof assertGuard === 'function') {
    await (assertGuard as (env: NodeJS.ProcessEnv) => unknown)(process.env);
  }

  const storeRaw = await openStore(await importOptional('./control-plane/runtimeStateStore.ts'));
  if (isRuntimeStore(storeRaw) && storeRaw.reconcileExecutionLost) {
    await storeRaw.reconcileExecutionLost();
  }

  const controlModule = await importOptional('./control-plane/index.ts');
  const createControlPlane = controlModule?.['createControlPlane'] as
    | ((deps: { graph: ReadOnlyContextGraphPort; store: unknown }) => ControlPlanePort)
    | undefined;
  const createTelemetrySink = controlModule?.['createTelemetrySink'] as
    | ((store: unknown) => TelemetrySinkPort)
    | undefined;

  const graph = await openGraph();
  let controlPlane: ControlPlanePort | undefined;
  let telemetrySink: TelemetrySinkPort | undefined;

  if (isRuntimeStore(storeRaw) && createTelemetrySink) {
    telemetrySink = createTelemetrySink(storeRaw);
  }

  if (graph && isRuntimeStore(storeRaw) && typeof createControlPlane === 'function') {
    controlPlane = createControlPlane({ graph, store: storeRaw });
  } else if (!graph) {
    process.stderr.write('control plane deferred: context graph unavailable\n');
  } else if (!isRuntimeStore(storeRaw)) {
    process.stderr.write('control plane deferred: runtime state store unavailable\n');
  }

  if (graph) {
    try {
      const meta = await graph.getSnapshotMetadata();
      process.env.CONTEXT_SNAPSHOT_HASH = meta.context_snapshot_hash;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'snapshot unavailable';
      process.stderr.write(`context snapshot hash unavailable: ${message}\n`);
    }
  }

  const transport = createVertexTransport({ env: process.env });
  const telemetry = new TelemetryCollector(telemetrySink);
  let agentPackage;
  try {
    agentPackage = await loadSpecPackage();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'package load failed';
    process.stderr.write(`agent-pkg unavailable: ${message}\n`);
  }
  const specHost = new SpecHost({
    transport,
    telemetry,
    env: process.env,
    package: agentPackage,
  });
  const http = createHttpWsServer({
    graph,
    controlPlane,
    telemetry: telemetrySink,
    telemetryCollector: telemetry,
    specHost,
    store: isRuntimeStore(storeRaw) ? (storeRaw as RuntimeStateStore) : undefined,
    env: process.env,
  });
  const parsed = Number(process.env.PORT);
  const port = Number.isFinite(parsed) && parsed > 0 ? parsed : 8080;
  if (process.env.TEMPORAL_ADDRESS && controlPlane && isRuntimeStore(storeRaw)) {
    try {
      const demoRoot = fileURLToPath(new URL('../', import.meta.url));
      const { startRemediationWorker } = await import('./runtime/sagaActivities.ts');
      const { openRuntimeStateStore } = await import('./control-plane/runtimeStateStore.ts');
      const store = storeRaw as Awaited<ReturnType<typeof openRuntimeStateStore>>;
      await startRemediationWorker({
        controlPlane,
        graph,
        store,
        demoRoot,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'worker start failed';
      process.stderr.write(`sre-remediation worker: ${message}\n`);
    }
  }
  await http.listen(port);
  process.stdout.write(
    `sre-agent-runtime listening on ${String(port)} control_plane=${String(Boolean(controlPlane))} graph=${String(Boolean(graph))}\n`,
  );
}

const entry = process.argv[1] ? resolve(process.argv[1]) : '';
const self = fileURLToPath(import.meta.url);
if (entry === self) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'startup failed';
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}

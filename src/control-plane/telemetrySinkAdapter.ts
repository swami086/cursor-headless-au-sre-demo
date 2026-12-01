import type { TelemetrySinkPort } from '../contracts/ports.ts';
import type { LlmTelemetryTick, SreStreamEvent } from '../contracts/schemas.ts';
import type { RuntimeStateStore } from './runtimeStateStore.ts';

type IncidentEventStore = Pick<RuntimeStateStore, 'appendIncidentEvent' | 'listIncidentEvents'>;

/** Bind `TelemetrySinkPort` to `RuntimeStateStore.appendIncidentEvent`. */
export function createTelemetrySink(store: IncidentEventStore): TelemetrySinkPort {
  return {
    async recordLlmCall(tick: LlmTelemetryTick): Promise<void> {
      const existing = await store.listIncidentEvents(tick.run_id);
      const seq = existing.reduce((max, event) => Math.max(max, event.seq), -1) + 1;
      const event: SreStreamEvent = {
        event: 'telemetry_llm_call',
        run_id: tick.run_id,
        at: new Date().toISOString(),
        seq,
        tick,
      };
      await store.appendIncidentEvent(event);
    },
    async emitIncidentEvent(event: SreStreamEvent): Promise<void> {
      await store.appendIncidentEvent(event);
    },
  };
}

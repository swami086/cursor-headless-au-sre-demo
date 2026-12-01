import type { AtomicActuationCheckResult } from '../contracts/ports.ts';
import {
  ActuationSimulatedEventSchema,
  SymptomCheckedEventSchema,
  type CandidateProposal,
  type SreStreamEvent,
  type SymptomMetric,
} from '../contracts/schemas.ts';
import type { RuntimeStateStore } from './runtimeStateStore.ts';

export interface SimulatedActuationRequest {
  readonly run_id: string;
  readonly candidate: CandidateProposal;
  readonly expected_red_button_generation: number;
  readonly context_snapshot_hash: string;
  readonly proposal_hash: string;
  readonly command?: string;
  readonly seq?: number;
}

export interface SimulatedActuationResult {
  readonly check: AtomicActuationCheckResult;
  readonly events: readonly SreStreamEvent[];
}

/** Fixture symptom check. One attempt, no live cluster read. */
export const SymptomComparator = {
  max_attempts: 1 as const,
  mode: 'fixture' as const,
  compare(metric: SymptomMetric): { readonly cleared: true; readonly observed_value: 0 } {
    void metric;
    return { cleared: true, observed_value: 0 };
  },
};

export class SimulatedEffectRunner {
  private readonly store: Pick<RuntimeStateStore, 'runAtomicActuationCheck'>;
  private readonly now: () => Date;

  constructor(
    store: Pick<RuntimeStateStore, 'runAtomicActuationCheck'>,
    now: () => Date = () => new Date(),
  ) {
    this.store = store;
    this.now = now;
  }

  async run(request: SimulatedActuationRequest): Promise<SimulatedActuationResult> {
    const at = this.now().toISOString();
    const seq = request.seq ?? 0;
    const symptom = SymptomComparator.compare(request.candidate.symptom_metric);
    const command = request.command
      ?? `simulate ${request.candidate.action_classes.join('+')} ${request.candidate.target_node_id}`;
    const events: readonly SreStreamEvent[] = [
      ActuationSimulatedEventSchema.parse({
        event: 'actuation_simulated',
        run_id: request.run_id,
        at,
        seq,
        candidate_id: request.candidate.candidate_id,
        proposal_hash: request.proposal_hash,
        dispatched: false,
        cluster_mutations: 0,
        command,
        undo_command: request.candidate.predeclared_undo_command,
      }),
      SymptomCheckedEventSchema.parse({
        event: 'symptom_checked',
        run_id: request.run_id,
        at,
        seq: seq + 1,
        candidate_id: request.candidate.candidate_id,
        symptom_metric: request.candidate.symptom_metric,
        mode: SymptomComparator.mode,
        max_attempts: SymptomComparator.max_attempts,
        cleared: symptom.cleared,
        observed_value: symptom.observed_value,
      }),
    ];
    const check = await this.store.runAtomicActuationCheck({
      run_id: request.run_id,
      proposal_hash: request.proposal_hash,
      expected_red_button_generation: request.expected_red_button_generation,
      context_snapshot_hash: request.context_snapshot_hash,
    }, events);
    if (check.outcome !== 'clean') return { check, events: [] };
    return { check, events };
  }
}

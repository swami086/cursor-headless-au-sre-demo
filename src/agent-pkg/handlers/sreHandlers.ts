import { createHash } from 'node:crypto';

import { defineHandler } from '@standardagents/spec';
import type { Message, ThreadState } from '@standardagents/spec';

import {
  type CandidateProposal,
  type ExecutionMode,
  type Gate1ValidationResult,
  type IncidentPhase,
  type PolicyDecision,
  type RankedCandidatesResult,
  type SpecialistFinding,
  SpecialistFindingSchema,
} from '../../contracts/schemas.ts';
import {
  vertex_gemini_pro,
  vertex_mistral_small_us,
} from '../../contracts/providers.ts';
import {
  sre_loop_frontier,
  sre_loop_hybrid,
  sre_loop_small,
} from '../agents/sreAgents.ts';

const ENTRY_AGENTS = {
  sre_loop_small,
  sre_loop_hybrid,
  sre_loop_frontier,
} as const;

type CoordinatorSubagent = { as: string; agent: string };

function coordinatorSubagents(agentId: string): readonly CoordinatorSubagent[] {
  const entry = ENTRY_AGENTS[agentId as keyof typeof ENTRY_AGENTS];
  const configured = entry?.sideA?.subagents;
  if (!Array.isArray(configured) || configured.length === 0) return [];
  return configured.map((item) => ({
    as: String(item.as),
    agent: String(item.agent),
  }));
}

function executionModeForAgent(agentId: string): ExecutionMode {
  if (agentId === 'sre_loop_hybrid') return 'hybrid';
  if (agentId === 'sre_loop_frontier') return 'frontier';
  return 'small';
}

function decideModelForAgent(agentId: string): string {
  return agentId === 'sre_loop_small' ? 'vertex_mistral_small_us' : 'vertex_gemini_pro';
}

function decideProviderForAgent(agentId: string) {
  return agentId === 'sre_loop_small' ? vertex_mistral_small_us.decision : vertex_gemini_pro.decision;
}

async function controlPlaneBase(state: ThreadState): Promise<string> {
  const base = await state.instanceEnv?.('CONTROL_PLANE_BASE_URL');
  if (!base) throw new Error('CONTROL_PLANE_BASE_URL is not configured');
  return base.replace(/\/$/, '');
}

async function controlPlaneHeaders(state: ThreadState): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const token = await state.instanceEnv?.('DEMO_BEARER_TOKEN');
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function controlPlanePost(state: ThreadState, path: string, body: unknown): Promise<unknown> {
  const response = await fetch(`${await controlPlaneBase(state)}${path}`, {
    method: 'POST',
    headers: await controlPlaneHeaders(state),
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`control_plane ${path} failed: ${response.status} ${text}`);
  return JSON.parse(text) as unknown;
}

async function controlPlaneGet(state: ThreadState, path: string): Promise<unknown> {
  const response = await fetch(`${await controlPlaneBase(state)}${path}`, {
    headers: await controlPlaneHeaders(state),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`control_plane ${path} failed: ${response.status} ${text}`);
  return JSON.parse(text) as unknown;
}

async function setPhase(state: ThreadState, phase: IncidentPhase): Promise<void> {
  const previous = await state.getValue<IncidentPhase>('incident_phase');
  await state.setValue('incident_phase', phase);
  state.emit('stage_changed', { from_phase: previous ?? null, to_phase: phase });
}

function parseFinding(content: string | null): SpecialistFinding | null {
  if (!content) return null;
  try {
    const parsed: unknown = JSON.parse(content);
    return SpecialistFindingSchema.parse(parsed);
  } catch {
    return null;
  }
}

function childFailed(reason: string | null | undefined): boolean {
  return reason === 'max_side_steps' || reason === 'step_error' || reason === 'session_fail';
}

async function spawnSpecialists(state: ThreadState): Promise<void> {
  const incident = state.arguments as Record<string, unknown>;
  const tasks: Array<Promise<unknown>> = [];
  for (const relationship of coordinatorSubagents(state.agentId)) {
    tasks.push(
      state.invokeTool('subagent_create', {
        agent: relationship.agent,
        relationship: relationship.as,
        blocking: false,
        arguments: incident,
      }),
    );
  }
  await Promise.all(tasks);
}

async function recordChildHandoff(state: ThreadState, message: Message): Promise<void> {
  const childThreadId = typeof message.metadata?.child_thread_id === 'string'
    ? message.metadata.child_thread_id
    : null;
  const entry = childThreadId
    ? state.children.find((child) => child.reference === childThreadId)
    : undefined;
  const specialist = entry?.relationship ?? 'unknown_specialist';
  const agentName = entry?.name ?? specialist;
  const child = childThreadId ? await state.getChildThread(childThreadId) : null;
  const status = child ? await child.status() : null;
  const knownSpecialist = coordinatorSubagents(state.agentId).some((item) => item.as === specialist)
    ? specialist as 'telemetry_k8s' | 'change_ast' | 'ops_jira_governance'
    : null;
  if (child && childFailed(status?.reason)) {
    await state.setValue(`finding:${specialist}`, { status: 'HANDOFF_FAILED', finding: null });
    if (knownSpecialist) {
      state.emit('specialist_handoff', {
        specialist_id: knownSpecialist,
        agent_name: agentName,
        status: 'HANDOFF_FAILED',
        finding: null,
      });
    }
    return;
  }
  const finding = parseFinding(message.content);
  if (!finding) {
    await state.setValue(`finding:${specialist}`, { status: 'HANDOFF_FAILED', finding: null });
    if (knownSpecialist) {
      state.emit('specialist_handoff', {
        specialist_id: knownSpecialist,
        agent_name: agentName,
        status: 'HANDOFF_FAILED',
        finding: null,
      });
    }
    return;
  }
  await state.setValue(`finding:${specialist}`, { status: 'submitted', finding });
  state.emit('specialist_handoff', {
    specialist_id: finding.specialist_id,
    agent_name: agentName,
    status: 'submitted',
    finding,
  });
}

async function allSpecialistsSettled(state: ThreadState): Promise<boolean> {
  for (const relationship of coordinatorSubagents(state.agentId)) {
    const record = await state.getValue<{ status: string }>(`finding:${relationship.as}`);
    if (!record) return false;
  }
  return true;
}

async function collectFindings(state: ThreadState): Promise<SpecialistFinding[]> {
  const findings: SpecialistFinding[] = [];
  const packSlice = packSliceFromArgs(state.arguments);
  for (const relationship of coordinatorSubagents(state.agentId)) {
    const packed = packSlice?.specialistFindings?.[relationship.as];
    if (packed) {
      findings.push(SpecialistFindingSchema.parse(packed));
      continue;
    }
    const record = await state.getValue<{ status: string; finding: SpecialistFinding | null }>(
      `finding:${relationship.as}`,
    );
    if (record?.status === 'submitted' && record.finding) findings.push(record.finding);
  }
  return findings;
}

function packSliceFromArgs(
  args: Record<string, unknown>,
): { specialistFindings?: Record<string, unknown> } | null {
  const raw = args['pack_slice'];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  return raw as { specialistFindings?: Record<string, unknown> };
}

function proposalHash(seed: string): string {
  return createHash('sha256').update(seed).digest('hex');
}

function candidateFromFinding(
  finding: SpecialistFinding,
  hintIndex: number,
  packSlice?: ReturnType<typeof packSliceFromArgs>,
): CandidateProposal | null {
  const hint = finding.proposed_candidates[hintIndex];
  if (!hint) return null;
  const action = hint.action_classes[0] ?? 'scale_out';
  const candidateId = `${finding.specialist_id}-${action}-${String(hintIndex)}`;
  const metricParam = hint.parameters['symptom_metric'];
  const packedMetric = typeof metricParam === 'string' ? metricParam : undefined;
  const undoFromHint = hint.predeclared_undo_command;
  const presetUndo = action === 'rollback_stateless_deploy'
    ? 'kubectl rollout undo deployment/checkout-service'
    : 'kubectl scale deployment/checkout-service --replicas=3';
  const presetMetric = action === 'scale_out' ? 'db.client.connections.wait_ms' : 'pgbouncer.active_clients';
  const usePackOverrides = packSlice !== null && packSlice !== undefined;
  return {
    candidate_id: candidateId,
    proposing_specialist: finding.specialist_id,
    action_classes: hint.action_classes,
    target_node_id: hint.target_node_id,
    parameters: hint.parameters,
    cited_node_ids: finding.cited_node_ids,
    cited_commits: finding.cited_commits,
    evidence_trace_ids: finding.evidence_trace_ids,
    predeclared_undo_command: usePackOverrides
      ? (undoFromHint ?? presetUndo)
      : presetUndo,
    symptom_metric: usePackOverrides
      ? (packedMetric ?? presetMetric)
      : presetMetric,
    proposal_hash: proposalHash(candidateId),
  };
}

function scoreMapFromDecide(result: { answers?: Record<string, unknown> }): Record<string, number> {
  const root = result.answers?.['root_cause_fit'];
  if (!root || typeof root !== 'object') return {};
  const probs = (root as { probabilities?: Record<string, number> }).probabilities;
  if (!probs || typeof probs !== 'object') return {};
  return probs;
}

async function runDecide(state: ThreadState, findings: SpecialistFinding[]): Promise<RankedCandidatesResult> {
  const mode = executionModeForAgent(state.agentId);
  const synthesisModel = decideModelForAgent(state.agentId);
  const result = await state.decide({
    provider: decideProviderForAgent(state.agentId),
    model: synthesisModel,
    context: JSON.stringify({ execution_mode: mode, specialist_findings: findings }),
    questions: {
      root_cause_fit: {
        type: 'score',
        instructions: 'Score each proposed candidate for root-cause fit without discarding runner-up proposals.',
        levels: ['low', 'medium', 'high'],
      },
    },
  });
  const existing = await state.getValue<RankedCandidatesResult>('ranked_candidates');
  if (existing?.ranked_candidates?.length) return existing;

  const scores = scoreMapFromDecide(result as { answers?: Record<string, unknown> });
  const packSlice = packSliceFromArgs(state.arguments);
  const built: CandidateProposal[] = [];
  for (const finding of findings) {
    for (let i = 0; i < finding.proposed_candidates.length; i += 1) {
      const candidate = candidateFromFinding(finding, i, packSlice);
      if (candidate) built.push(candidate);
    }
  }
  const ranked_candidates = built
    .map((candidate) => {
      const action = candidate.action_classes[0] ?? candidate.candidate_id;
      const fit = scores[action] ?? scores[candidate.candidate_id] ?? 0.5;
      return {
        rank: 0,
        root_cause_fit: fit,
        probability_source: 'structured_rubric' as const,
        logprobs_available: false as const,
        candidate,
      };
    })
    .sort((a, b) => b.root_cause_fit - a.root_cause_fit)
    .map((item, index) => ({ ...item, rank: index + 1 }));

  const ranked: RankedCandidatesResult = {
    execution_mode: mode,
    synthesis_model: result.model ?? synthesisModel,
    ranked_candidates,
  };
  await state.setValue('ranked_candidates', ranked);
  state.emit('decision_ranked', { result: ranked });
  return ranked;
}

function isHumanApproval(message: Message): boolean {
  return message.role === 'user' && (message.content?.includes('approve') ?? false);
}

export const sre_stage_coordinator = defineHandler({
  description: 'Deterministic five-stage SRE remediation coordinator (Stages 1–5).',
  execute: async (state, message) => {
    const phase = (await state.getValue<IncidentPhase>('incident_phase')) ?? 'RECEIVED';
    const implicitChild = message.metadata?.parentCommunication === 'implicit';

    if (implicitChild) {
      await recordChildHandoff(state, message);
      if (await allSpecialistsSettled(state)) {
        await setPhase(state, 'STAGE_3_PROPOSING');
        const findings = await collectFindings(state);
        const ranked = await runDecide(state, findings);
        await state.setValue('ranked_candidates', ranked);
        await setPhase(state, 'STAGE_4_VALIDATING');
        const snapshot = (await state.getValue<string>('context_snapshot_hash'))
          ?? (await state.instanceEnv?.('CONTEXT_SNAPSHOT_HASH'))
          ?? 'a1'.repeat(32);
        const gateResults = await controlPlanePost(state, '/api/control-plane/validate-gate1', {
          ranked,
          context_snapshot_hash: snapshot,
        }) as Gate1ValidationResult[];
        await state.setValue('gate1_results', gateResults);
        state.emit('gate1_validated', { results: gateResults });
        await setPhase(state, 'STAGE_5_POLICY_EVAL');
        const passed = gateResults.find((item) => item.gate1_status === 'GATE_PASSED');
        const topRanked = ranked.ranked_candidates.find(
          (item) => item.candidate.candidate_id === passed?.candidate_id,
        ) ?? ranked.ranked_candidates.find((item) =>
          gateResults.some((g) => g.candidate_id === item.candidate.candidate_id && g.gate1_status === 'GATE_PASSED')
        );
        const top = topRanked?.candidate;
        if (!top || !passed) {
          await setPhase(state, 'ESCALATED_NO_VALID_FIX');
          await state.stopSession();
          return;
        }
        const policy = (await controlPlanePost(state, '/api/control-plane/evaluate-policy', {
          candidate: top,
          validation: passed,
          pack_id: (await state.getValue('policy_pack_id')) ?? 'v1-level2-default',
          red_button: await controlPlaneGet(state, '/api/control-plane/red-button'),
          snapshot_hash: snapshot,
        })) as PolicyDecision;
        await state.setValue('policy_decision', policy);
        state.emit('policy_evaluated', { decision: policy });
        if (policy.decision === 'require_human') {
          await setPhase(state, 'AWAITING_HUMAN');
          return;
        }
        if (policy.decision === 'deny') {
          await setPhase(state, 'BLOCKED_POLICY_DENY');
          await state.stopSession();
          return;
        }
        await setPhase(state, 'SIMULATED_ACTUATION');
        await controlPlanePost(state, '/api/control-plane/actuate', {
          run_id: state.threadId,
          proposal_hash: top.proposal_hash,
          expected_red_button_generation: 0,
          context_snapshot_hash: (await state.getValue<string>('context_snapshot_hash')) ?? 'aa'.repeat(32),
        });
        await state.stopSession();
      }
      return;
    }

    if (phase === 'AWAITING_HUMAN' && isHumanApproval(message)) {
      await setPhase(state, 'RECHECK_RED_BUTTON_AND_SNAPSHOT');
      const ranked = await state.getValue<RankedCandidatesResult>('ranked_candidates');
      const top = ranked?.ranked_candidates[0]?.candidate;
      if (!top) {
        await state.stopSession();
        return;
      }
      await controlPlanePost(state, '/api/control-plane/actuate', {
        run_id: state.threadId,
        proposal_hash: top.proposal_hash,
        expected_red_button_generation: 0,
        context_snapshot_hash: (await state.getValue<string>('context_snapshot_hash')) ?? 'aa'.repeat(32),
      });
      await state.stopSession();
      return;
    }

    if (phase === 'RECEIVED' || phase === 'STAGE_1_DETECTED') {
      const snapshot = await state.instanceEnv?.('CONTEXT_SNAPSHOT_HASH');
      if (snapshot) await state.setValue('context_snapshot_hash', snapshot);
      await setPhase(state, 'STAGE_1_DETECTED');
      await setPhase(state, 'STAGE_2_INVESTIGATING');
      await spawnSpecialists(state);
      return;
    }
  },
});

export const fail_closed_specialist_peer = defineHandler({
  description: 'Fails the specialist session unless the prompt side submitted structured finding_json.',
  execute: async (state, message) => {
    if (message.metadata?.session_stop === 'submit_finding') return;
    const finding = parseFinding(message.content);
    if (finding) return;
    await state.notifyParent(JSON.stringify({ status: 'HANDOFF_FAILED' }));
    await state.stopSession();
  },
});

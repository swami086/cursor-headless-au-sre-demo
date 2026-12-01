import type { CloudEventNormalizedData, PolicyManifest, ScenarioPackManifest } from '../contracts/schemas.ts';

export interface CorrelationNode {
  readonly node_id: string;
  readonly aliases: ReadonlyArray<{ namespace: string; value: string }>;
}

export interface CorrelationEdge {
  readonly edge_id: string;
  readonly source_node_id: string;
  readonly target_node_id: string;
  readonly edge_kind: 'CAUSAL_CANDIDATE';
  readonly weight: number;
  readonly metadata_json: string;
}

export class CorrelationEngine {
  private readonly policies: ReadonlyMap<string, PolicyManifest>;

  constructor(policies: ReadonlyMap<string, PolicyManifest>) {
    this.policies = policies;
  }

  correlate(
    pack: ScenarioPackManifest,
    incoming: CloudEventNormalizedData,
    receivedAt: string,
  ): readonly CorrelationEdge[] {
    const policyIds = pack.metadata.policyRefs;
    const nodes: CorrelationNode[] = pack.spec.nodes.map((node) => ({
      node_id: node.node_id,
      aliases: node.aliases,
    }));
    const edges: CorrelationEdge[] = [];
    for (const policyId of policyIds) {
      const policy = this.policies.get(policyId);
      const correlate = policy?.spec.correlate;
      if (!correlate) continue;
      if (!correlate.sourceEventKinds.includes(incoming.eventKind)) continue;
      for (const alias of incoming.aliases) {
        const candidates = nodes
          .filter((node) => node.aliases.some((entry) =>
            entry.namespace === alias.namespace && entry.value === alias.value))
          .sort((a, b) => a.node_id.localeCompare(b.node_id));
        const target = candidates[0];
        if (!target) continue;
        const edge_id = `corr:${incoming.eventKind}:${alias.namespace}:${alias.value}:${target.node_id}`;
        edges.push({
          edge_id,
          source_node_id: incoming.eventKind,
          target_node_id: target.node_id,
          edge_kind: 'CAUSAL_CANDIDATE',
          weight: 1,
          metadata_json: JSON.stringify({
            rule_id: policyId,
            matched_alias: alias,
            time_delta_seconds: 0,
            temporalWindowSeconds: correlate.temporalWindowSeconds,
            received_at: receivedAt,
          }),
        });
      }
    }
    return edges;
  }
}

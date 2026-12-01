import { defineAgent } from '@standardagents/spec';

const specialistHooks = [
  'cap_specialist_history',
  'audit_tool_started',
  'audit_tool_done',
  'sanitize_untrusted_strings',
] as const;

function specialistAgent(
  name: string,
  prompt: string,
  description: string,
) {
  return defineAgent({
    name,
    primary: false,
    exposeAsTool: true,
    toolDescription: description,
    maxSessionTurns: 6,
    hooks: [...specialistHooks],
    sideA: {
      label: 'Specialist',
      prompt,
      maxSteps: 4,
      stopOnResponse: false,
      sessionStop: { name: 'submit_finding', messageProperty: 'finding_json' },
    },
    sideB: {
      handler: 'fail_closed_specialist_peer',
    },
  });
}

export function defineDomainSpecialist<Id extends string>(input: {
  specialistId: Id;
  description: string;
  promptPrefix?: string;
}): Record<`${Id}_small` | `${Id}_eu` | `${Id}_frontier`, ReturnType<typeof specialistAgent>> {
  const prefix = input.promptPrefix ?? `${input.specialistId}_prompt`;
  const { specialistId, description } = input;
  return {
    [`${specialistId}_small`]: specialistAgent(
      `${specialistId}_small`,
      `${prefix}_small`,
      `${description} (US Mistral small).`,
    ),
    [`${specialistId}_eu`]: specialistAgent(
      `${specialistId}_eu`,
      `${prefix}_eu`,
      `${description} (EU Mistral small, Hybrid).`,
    ),
    [`${specialistId}_frontier`]: specialistAgent(
      `${specialistId}_frontier`,
      `${prefix}_frontier`,
      `${description} (Gemini frontier).`,
    ),
  } as Record<`${Id}_small` | `${Id}_eu` | `${Id}_frontier`, ReturnType<typeof specialistAgent>>;
}

const specialists = {
  ...defineDomainSpecialist({
    specialistId: 'telemetry_k8s',
    description: 'Telemetry and Kubernetes investigator',
  }),
  ...defineDomainSpecialist({
    specialistId: 'change_ast',
    description: 'Change and Orbit AST investigator',
  }),
  ...defineDomainSpecialist({
    specialistId: 'ops_jira_gov',
    description: 'Ops, Jira, and governance investigator',
  }),
} as const;

const subagentsSmall = [
  { agent: 'telemetry_k8s_small', as: 'telemetry_k8s', parentCommunication: 'implicit' as const, maxInstances: 1 },
  { agent: 'change_ast_small', as: 'change_ast', parentCommunication: 'implicit' as const, maxInstances: 1 },
  { agent: 'ops_jira_gov_small', as: 'ops_jira_governance', parentCommunication: 'implicit' as const, maxInstances: 1 },
];

const subagentsEu = [
  { agent: 'telemetry_k8s_eu', as: 'telemetry_k8s', parentCommunication: 'implicit' as const, maxInstances: 1 },
  { agent: 'change_ast_eu', as: 'change_ast', parentCommunication: 'implicit' as const, maxInstances: 1 },
  { agent: 'ops_jira_gov_eu', as: 'ops_jira_governance', parentCommunication: 'implicit' as const, maxInstances: 1 },
];

const subagentsFrontier = [
  { agent: 'telemetry_k8s_frontier', as: 'telemetry_k8s', parentCommunication: 'implicit' as const, maxInstances: 1 },
  { agent: 'change_ast_frontier', as: 'change_ast', parentCommunication: 'implicit' as const, maxInstances: 1 },
  { agent: 'ops_jira_gov_frontier', as: 'ops_jira_governance', parentCommunication: 'implicit' as const, maxInstances: 1 },
];

function entryAgent(name: string, subagents: typeof subagentsSmall, description: string) {
  return defineAgent({
    name,
    primary: true,
    maxSessionTurns: 20,
    description,
    sideA: {
      label: 'Coordinator',
      handler: 'sre_stage_coordinator',
      subagents,
    },
    sideB: {
      human: true,
      label: 'On-Call Approver',
    },
  });
}

export const sre_loop_small = entryAgent(
  'sre_loop_small',
  subagentsSmall,
  'Full Small SRE loop (US Mistral specialists + Mistral decide).',
);

export const sre_loop_hybrid = entryAgent(
  'sre_loop_hybrid',
  subagentsEu,
  'Hybrid tiered SRE loop (EU Mistral specialists + Gemini decide).',
);

export const sre_loop_frontier = entryAgent(
  'sre_loop_frontier',
  subagentsFrontier,
  'Full Frontier SRE loop (Gemini specialists + Gemini decide).',
);

export const specialistAgents = specialists;

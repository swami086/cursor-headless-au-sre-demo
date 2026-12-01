# Goldfish Annotated Review Report

* **Status:** resolved, applied, and closed 2026-11-12. Post-apply bounds are in `consolidated_review_report.md`. Stage 9 re-audit was not taken.
* **Target:** `sre-standard-agent-demo/docs/designs/declarative-context-graph-and-canvas.md` (`Full File: Lines 1–468`)
* **Torbit Verification:** `sre-standard-agent-demo/.cache/torbit-code.duckdb` (`952` files, `3,534` definitions, `423` imports, `7,094` relationships at `bf9f24f113ffe99f1c90cb2b49096f3d9525e30e`)

## Prioritized Findings & AI Suggestions

### C-B1: `ACTIVE_APPLY_PHASES` Omits `AWAITING_HUMAN` & Includes Terminal `SAGA_ROLLED_BACK` [`egm-design`, `egm-comprehension`, `egm-zoom-out`] - Severity: High
*   **Affected Scope:** [Lines 73-74, 216, 290, 322, 413](./declarative-context-graph-and-canvas.md#L73-L74) (`CUJ 2`, `Proposed Architecture`, `Risks & Mitigations`, `Items 2 & 12b`)
*   **Discrepancy Description:** Direct canvas `POST /api/context-graph/terraform/apply-patch` does not block on `AWAITING_HUMAN` (allowing direct `.tf` writes during the 24h Saga wait) and includes terminal `SAGA_ROLLED_BACK` (blocking future edits after rollback finishes).
*   **Rationale:** `INCIDENT_PHASES` in `src/contracts/schemas.ts:40–57` parks Stage 5 human-gated runs on `'AWAITING_HUMAN'`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Including `'AWAITING_HUMAN'` in `ACTIVE_APPLY_PHASES` and excluding terminal `'SAGA_ROLLED_BACK'` and `'SYMPTOM_VERIFIED_CLOSED'` aligns the phase lock with `CUJ 2` without adding a second lock service.
*   ***Proposed Edit:***
    *   Location: `Proposed Architecture`, `Item 2`, `Item 12b`
    *   Change: Define `ACTIVE_APPLY_PHASES = ['STAGE_1_DETECTED', 'STAGE_2_INVESTIGATING', 'STAGE_3_PROPOSING', 'STAGE_4_VALIDATING', 'STAGE_5_POLICY_EVAL', 'AWAITING_HUMAN', 'RECHECK_RED_BUTTON_AND_SNAPSHOT', 'SIMULATED_ACTUATION', 'REMEDIATION_APPLYING', 'CANARY_VERIFYING', 'SAGA_COMPENSATING']`.

### C-B2: `degree > 50` Deletion Disconnects Live Multi-Hop Paths & Stepper Drift [`egm-design`, `egm-zoom-out`, `egm-comprehension`] - Severity: High
*   **Affected Scope:** [Lines 69-71, 156-158, 229, 379](./declarative-context-graph-and-canvas.md#L156-L158) (`CUJ 2`, `DuckDB Hub`, `Item 9`)
*   **Discrepancy Description:** Deleting all `degree > 50` vertices removes shared repos/IAM/seed services on 5–7-hop paths, and re-running `ANY SHORTEST` on hop-stepper clicks introduces tie-break drift.
*   **Rationale:** Stage 8 mediated fix: keep hubs in `ops.graph_nodes`, exclude container kinds (`VPC`, `Cluster`, `Namespace`, `placeholderExternalNode`) only as intermediate traversal relays (never dropping seed/target nodes), pre-compute deterministic causal subgraphs at Stitcher publish time, and slice that stored subgraph across Capsules, `expand_node_neighborhood`, and the `1..8` (default `3`) hop stepper.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Preserves deterministic multi-hop paths across all consumers with one path computation per generation.
*   ***Proposed Edit:***
    *   Location: `CUJ 2`, `Proposed Architecture (B3 DuckDB Hub)`, `Item 9`
    *   Change: Specify publish-time canonical path materialization into `ops.causal_paths(generation_id, root_node_id, target_node_id, hop_count, path_node_ids, path_edge_ids)` and hop-slicing across all readers.

### C-B3: Phase 1 Build/Test Breakage (`build-workflows.mjs`, `Dockerfile`, `predeclared_undo_command`) [`egm-codebase-details`, `egm-implementation-readiness`] - Severity: High
*   **Affected Scope:** [Lines 299-305, 314, 329, 437-438](./declarative-context-graph-and-canvas.md#L299-L316) (`Phases`, `Items 1, 3, 15`)
*   **Discrepancy Description:** Phase 1 `"build"` calls `scripts/build-workflows.mjs` (created in Phase 5); `CandidateProposalSchema.predeclared_undo_command` `.min(1)` breaks `tests/control-plane-stages.test.ts:194, 456`; `Dockerfile` omits `COPY tsconfig.json ./` and drops `INSTALL quack; LOAD quack;`.
*   **Rationale:** Torbit confirms `scripts/build-workflows.mjs` does not exist at `bf9f24f` and `schemas.ts:94` types `predeclared_undo_command: z.string()`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Keeps `npm run build && npm test` green at the end of every phase.
*   ***Proposed Edit:***
    *   Location: `Implementation Phases`, `Items 1, 3, 15`
    *   Change: Defer `"build:workflows"` script addition to Phase 5; keep `CandidateProposalSchema.predeclared_undo_command: z.string()` (enforce `.min(1)` on `RemediationSagaInputSchema.undo_spec` and optional `ActionHintSchema.predeclared_undo_command`); add `COPY tsconfig.json ./` and preserve `INSTALL quack; LOAD quack;` in `Dockerfile`.

### C-B4: Executable Preset A/B/C/D YAML + CEL Expressions & Zero-Arg `Gate1Validator` [`egm-implementation-readiness`, `egm-codebase-details`, `egm-comprehension`] - Severity: High
*   **Affected Scope:** [Lines 180-211, 370, 417-422, 449](./declarative-context-graph-and-canvas.md#L367-L423) (`Items 8, 13, 16`)
*   **Discrepancy Description:** `new Gate1Validator()` (`gate1Validator.ts:162`, called with zero args by `controlPlaneFacade.ts:20` and tests) requires complete Preset A and Preset D CEL `bindings`, `variables[]`, `invariant`, and `passTemplate`/`failTemplate` (matching `"6 * 80 + 40 = 520 > 200"`, `"1 * 80 + 40 = 120 <= 200"`, `"3 * 40 + 40 = 160 <= 200"`, and `"jira:PLAT-1092"`), plus candidate-only forever-human action placement on Preset B.
*   **Rationale:** Verified against `src/control-plane/gate1Validator.ts:270–336`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Eliminates implementer guesswork while preserving every existing Gate 1 test assertion.
*   ***Proposed Edit:***
    *   Location: `Items 8, 13, 16`
    *   Change: Inline complete Preset A & Preset D `Policy` CEL specs, Preset B candidate-only forever-human findings, zero-arg `new Gate1Validator()` default registry loading, and the `120 <= 200` test assertion.

### C-B5: Temporal Saga Activity Interfaces, Signal Payloads, Terminal Phases & `otlp` SQL [`egm-implementation-readiness`, `egm-design`, `egm-comprehension`] - Severity: High
*   **Affected Scope:** [Lines 160, 220-225, 380, 398-401, 412](./declarative-context-graph-and-canvas.md#L395-L415) (`B2/B3`, `Items 9, 11, 12b, 15`)
*   **Discrepancy Description:** Missing `SagaActivities` TypeScript interface, signal payloads, `REJECTED_BY_HUMAN` / `HANDOFF_FAILED` terminal phases, fail-closed canary comparator over `read_otlp_metrics_gauge` / `read_otlp_metrics_sum`, SQL `duration / 1000000` (not `duration_ns` / `1_000_000n`), and `TEMPORAL_ADDRESS=temporal:7233` in Compose.
*   **Rationale:** Verified against `duckdb-otlp` `0.8.0` schema and `INCIDENT_PHASES` (`schemas.ts:40–57`).
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Makes `remediationSagaWorkflow.ts` and `sagaActivities.ts` directly implementable without new phase strings.
*   ***Proposed Edit:***
    *   Location: `Proposed Architecture`, `Items 9, 11, 12b, 15`
    *   Change: Add `SagaActivities` interface, signal schemas, `REJECTED_BY_HUMAN`/`HANDOFF_FAILED` mappings, canary threshold rule, `duration / 1000000.0` SQL view, and `TEMPORAL_ADDRESS=temporal:7233` on Compose `sre-agent-runtime`.

### C-B6: Ingest SQLite DDL, Zod/Port Contracts & `specHost.ts` / `vertexFetch.ts` Replay Wiring [`egm-implementation-readiness`, `egm-codebase-details`, `egm-zoom-out`] - Severity: High
*   **Affected Scope:** [Lines 329-331, 361-363, 408-414](./declarative-context-graph-and-canvas.md#L325-L415) (`Items 3, 7, 12a, 12b`)
*   **Discrepancy Description:** Missing DDL for `ingest_dedup` / `ingest_quarantine` (in `./data/runtime_state.sqlite` outside `kill_switch` txns) + `runs.generation_id` pin, field shapes for new Zod/port/HTTP contracts, `specHost.ts` hook signature alignment with `sreHooks.ts:81–120`, and `selectGoldenTrace(traces, modelDefinition, relationship?)` in `vertexFetch.ts:194` & `vertexGeminiProvider.ts:223` + `scripts/golden-traces.json`.
*   **Rationale:** Torbit `gl_edge` confirmed `selectGoldenTrace` is called by both `vertexFetch.ts:220` (`replayResult`) and `vertexGeminiProvider.ts:223` (`replayGemini`), while `sreHooks.ts` already implements `(state, toolCall, toolResult)`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Keeps `RuntimeStateStore` unified on `./data/runtime_state.sqlite`, preserves `sreHooks.ts`, and updates both golden-trace callers cleanly.
*   ***Proposed Edit:***
    *   Location: `Items 3, 7, 12a, 12b`
    *   Change: Inline exact SQLite DDL, Zod/port/HTTP field contracts, `specHost.ts` `RuntimeHook` alignment with `sreHooks.ts`, and `vertexFetch.ts` + `vertexGeminiProvider.ts` + `scripts/golden-traces.json` `[Modify]` entries.

### C-B7: Host `HCL_EDIT_BIN` Fallback, Phased Baseline Framing & `256MB` DuckDB Limit [`egm-zoom-out`, `egm-implementation-readiness`, `egm-design`, `egm-comprehension`] - Severity: High
*   **Affected Scope:** [Lines 9-18, 213, 280-282, 354, 437, 449](./declarative-context-graph-and-canvas.md#L272-L357) (`Overview`, `NFRs`, `Items 6, 15, 16`)
*   **Discrepancy Description:** `npm test` on macOS/CI lacks `/usr/local/bin/hcledit`, 1 GiB Cloud Run pods need `memory_limit = '256MB'`, and Phases 1–4 vs 5–6 baseline progression should be explicit.
*   **Rationale:** Ensures Docker-free `npm test` passes on Darwin and Linux hosts while fitting 1 GiB Cloud Run memory limits.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Resolves `process.env.HCL_EDIT_BIN ?? '/usr/local/bin/hcledit'` with a built-in scalar `.tf` test adapter when the binary is absent on host machines, pins the GitHub release URL, and sets `memory_limit = '256MB'`.
*   ***Proposed Edit:***
    *   Location: `Overview`, `NFRs`, `Items 6, 9, 15, 16`
    *   Change: Add `HCL_EDIT_BIN` + host fallback contract, pin release URL, set `memory_limit = '256MB'`, and state Phases 1–4 two-container baseline vs Phases 5–6 Compose Saga/connector profiles.

### C-M1 through C-M6 & C-N1 through C-N4 [`All Reviewers`] - Severity: Medium / Low
*   **Affected Scope:** `Full File` (`Lines 1–468`)
*   **Discrepancy Description:** Single Stitcher publisher lease + `openGraph()` precedence (`C-M1`); reuse `sreAgents.ts:10` `specialistAgent()` + all four `SPECIALIST_RELATIONSHIPS` sites in `sreHandlers.ts:107, 139, 176, 184` (`C-M2`); verbatim `literals.ts` arrays + `ops.graph_nodes.file_path` + PGQ DDL + inner digest byte rules (`C-M3`); `401` on unset webhook secrets + strict single-queue worker binding + `mcp-allowlist.json` shape (`C-M4`); consistent `B1`–`B5` + `WebUI` labels, single-concept `Alternatives A–H` headings, and altitude cleanup (`C-M5`); single canvas name (**Connected Estate Canvas**), `../../` path consistency, split `Item 12a` / `12b`, `[Modify]` tags, and acronym expansions (`C-M6`); plus diagram arrow to `B3`, `:18080` vs `:18081` note, plain inline assertion strings, GitHub issue links, and Cartography/`scopedEnv` glosses (`C-N1`–`C-N4`).
*   ***AI Suggestion:*** PROPOSE FIX (all accepted and applied in batch)
*   ***Justification:*** Every item directly sharpens architectural clarity, codebase reuse, and zero-ambiguity implementation readiness.
*   ***Proposed Edit:*** Applied across `FeatureRange` and `DetailedRange` in `declarative-context-graph-and-canvas.md` and synchronized in `design_draft.md`.

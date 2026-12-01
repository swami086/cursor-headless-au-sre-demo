# Goldfish Review Report — Stage 9: Implementation Readiness Test (`DetailedRange`)

* **Target:** [`declarative-context-graph-and-canvas.md`](./declarative-context-graph-and-canvas.md) (`DetailedRange: Lines 295–468`)
* **Reviewers:**
  * `[Stage 9 Readiness](cbf3c739-a1f1-4364-8c86-ef1c7a1f6bea)` (`egm-implementation-readiness`, `implementation-readiness-standard.md`)
  * `[Stage 9 Codebase Details](a1497c52-b9b3-4970-b6d7-a09738650015)` (`egm-codebase-details`, `implementation-readiness-standard.md`)
  * `[Stage 9 Style DetailedRange](0bee8bd0-48bf-4f3d-8210-7c3c5e3a8b76)` (`egm-style`)

---

## Prioritized Findings

### 🔴 B1. Phase 1 `build` Script References `build-workflows.mjs` Created in Phase 5 (`egm-codebase-details`, `egm-implementation-readiness`)
* **Affected Scope:** `Implementation Phases` (`L299–301`), `Item 1` (`L314`), `Item 11` (`L395–401`)
* **Finding:** Item 1 rewrites `"build"` to call `node scripts/build-workflows.mjs` in Phase 1, while `scripts/build-workflows.mjs` is created in Phase 5, breaking `npm run build` in Phases 1–4. `Dockerfile` build stage (`Item 15`, `L437`) also needs `COPY tsconfig.json ./` for `npm run typecheck` and must retain `INSTALL quack; LOAD quack;` beside `duckpgq` and `otlp`.
* **Guidance:** Keep `"build"` unchanged in Phase 1 and add `"build:workflows"` in Phase 5 alongside `scripts/build-workflows.mjs`; copy `tsconfig.json` and preserve `INSTALL quack; LOAD quack;` in `Dockerfile`.

### 🔴 B2. `CandidateProposalSchema.predeclared_undo_command` `.min(1)` Breaks Existing Preset B Fixture (`egm-implementation-readiness`, `egm-codebase-details`)
* **Affected Scope:** `Item 3` (`L329`); `src/contracts/schemas.ts:94`; `tests/control-plane-stages.test.ts:194, 456`
* **Finding:** Existing tests construct Preset B candidates with `predeclared_undo_command: ''` and whitespace `'   '` (tested at Stage 5 `MISSING_UNDO_COMMAND`). Changing `CandidateProposalSchema.predeclared_undo_command` from `z.string()` to `.min(1)` breaks Phase 1 `npm test`.
* **Guidance:** Keep `CandidateProposalSchema.predeclared_undo_command` as `z.string()`; enforce non-empty `undo_spec` on `RemediationSagaInputSchema` and optional `.min(1)` on `ActionHintSchema` only.

### 🔴 B3. Missing Executable Preset A/B/C/D YAML + CEL Expressions & `120 <= 200` Test Case (`egm-implementation-readiness`, `egm-codebase-details`)
* **Affected Scope:** `Item 8` (`L369–373`), `Item 13` (`L417–422`), `Item 16` (`L449`)
* **Finding:** `new Gate1Validator()` (zero-arg constructor called by `controlPlaneFacade.ts` and tests) needs exact `bindings`, `variables[]`, `invariant`, and `passTemplate`/`failTemplate` YAML for Presets A–D (including `1 * 80 + 40 = 120 <= 200` at `control-plane-stages.test.ts:349–350`), and Preset B's forever-human action classes live on `specialistFindings` candidates (not top-level `ScenarioPack` keys).

### 🔴 B4. Missing Temporal Saga Activity Interfaces, Canary Thresholds & Signal Payloads (`egm-implementation-readiness`, `egm-codebase-details`)
* **Affected Scope:** `Item 11` (`L398–401`), `Item 12` (`L412–413`)
* **Finding:** `remediationSagaWorkflow.ts` needs exact `SagaActivities` TypeScript signatures, `proxyActivities` timeouts/retries, `approveSignal`/`rejectSignal`/`redButtonSignal` payloads, `24h` timeout phase (`HANDOFF_FAILED`) / reject phase (`REJECTED_BY_HUMAN`), and numeric canary threshold rules.

### 🔴 B5. Unspecified Schemas/Types for Ingest SQLite Store, New Zod Contracts, HTTP Routes & Hook Reconciliation (`egm-implementation-readiness`, `egm-codebase-details`)
* **Affected Scope:** `Item 3` (`L329–331`), `Item 7` (`L361–363`), `Item 10` (`L383–392`), `Item 12` (`L408–414`)
* **Finding:** Lock exact DDL + file path (`./data/ingest_state.sqlite`) + TTL/eviction for `ingest_dedup` and `ingest_quarantine`; field definitions for `ScenarioPackManifestSchema`, `PolicyManifestSchema`, `TerraformPatch*Schema`, `TopologyGraphEnvelopeSchema`, and `ControlPlanePort` method signatures; `sreHooks.ts` (`Modify`) + `vertexFetch.ts` / `golden-traces.json` (`Modify`) for hook and `(relationship, model_definition)` replay; and `HCL_EDIT_BIN` override / fallback so `npm test` runs on macOS hosts without `/usr/local/bin/hcledit`.

### 🟡 M1–M6. Literal Array Members, `sreHandlers.ts` Loops, Repository Precedence, `mcp-allowlist.json` & Style Tags (`all Stage 9 reviewers`)
* Spell out all members of `INCIDENT_PHASES`, `REVERSIBLE_ACTION_CLASSES`, `CANONICAL_ALIAS_KEYS`, and `CAUSAL_EDGE_KINDS` (including `PROVISIONED_BY_TF` and `CAUSAL_CANDIDATE`), plus `ops.graph_nodes.file_path`.
* Update all three `SPECIALIST_RELATIONSHIPS` loops in `sreHandlers.ts` (`spawnSpecialists`, `allSpecialistsSettled`, `collectFindings`) and preserve Preset A default undo/metric strings when `pack_slice` is absent.
* Specify `server.ts` `openGraph()` precedence (`CONTEXT_GRAPH_SNAPSHOT_DIR` vs `CONTEXT_GRAPH_QUACK_URL`), exact `CREATE OR REPLACE PROPERTY GRAPH` DDL + canonical path table in `Item 9`, and initial `config/mcp-allowlist.json` shape.
* Split `Item 12` cleanly into `12a` and `12b` headings, add `([Modify])` tags on every modified file in `Item 10`, give `mcpClientBridge.ts` an imperative verb, standardize `../../` vs package-root command notes, and clarify port `18080` (local Compose) vs `18081` (IAP tunnel).

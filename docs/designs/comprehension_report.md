## What this proposes

The design replaces the demo's hardcoded incident scenarios with a data-driven SRE control plane. A DuckDB 2.0 database, using the `duckpgq` and `otlp` extensions, is meant to answer causal questions of one to eight hops across code structure, cloud and Kubernetes assets, telemetry, webhooks, and Terraform. Teams add a specialist by dropping a package in `agents/packed`, and add a situation by writing `ScenarioPack` and `Policy` YAML, without further edits to the stage coordinator. A browser canvas draws that lineage and previews comment-preserving Terraform edits. After Stage 5 parks a protected change for a person, a Temporal workflow rechecks safety, edits the `.tf` file, watches a canary metric, and restores a byte-for-byte backup if the canary fails or the operator hits the Red Button. Default local runs stay free of cloud credentials; Cartography, Neo4j, and the telemetry collector start only under extra Compose profiles.

## How the existing system works, per this document

The demo already runs a five-stage incident loop, from detection through a policy decision that can wait for a person, on Standard Agent Specification v0.2.0 and a DuckDB context graph. Preset A is `checkout-service` exhausting PgBouncer connections after a pool-size change from 40 to 80; Preset B always waits for a human on stateful database and IAM changes; Preset C fires a Red Button abort at 120 milliseconds. The capacity arithmetic, the allowed metric and specialist names, and the links among three specialists are hardcoded in TypeScript for that checkout scenario, so onboarding another service means changing control-plane code. Walks stop at two hops, the console shows only text logs, and once Stage 5 is waiting on a person the later wait, recheck, file edit, and rollback sit in process memory and vanish on restart.

## Findings

* **Reviewer:** `[Stage 6 Comprehension Test](903abfdb-9bc8-48b8-ae87-5b20686f680b)` (`egm-comprehension`, Grok 4.7)
* **Target:** [`declarative-context-graph-and-canvas.md`](./declarative-context-graph-and-canvas.md) (`Lines 1–468`)

### 1. Major — Offline `ScenarioPack` / `.tf` / Webhook Writers Into DuckDB Generations Are Unnamed
* **Affected Scope:** DuckDB hub (`§2`), webhook step 4, `indexTerraformDirectory` (`§7` and `Item 6`), `CUJ 1`, Compose service `duckdb-context-graph`, `Items 9 & 13`.
* **Discrepancy Description & Rationale:** Cartography -> APOC -> Parquet and OTel rotated files -> `otlp` views are concrete, whereas offline `ScenarioPack` nodes/edges, `indexTerraformDirectory` `.tf` nodes, and delta webhooks lack an explicit writer step into `snapshots/gen_<tag>/` (or seeded DuckDB tables), and `duckdb-context-graph` (`:9494`) vs node-local `DuckDBSnapshotGraphRepository` precedence in Compose is unstated.

### 2. Major — Inner Component Digests Inside `context_snapshot_hash` Lack Canonical Byte Rules
* **Affected Scope:** `context_snapshot_hash` (`§2.4`), saga recheck (`§8`), `409 SNAPSHOT_MISMATCH` (`§7.3`).
* **Discrepancy Description & Rationale:** Outer JSON is sorted-key `sha256`, while inner digests (`manifest_bundle_digest`, `node_edge_digest`, `plugin_and_allowlist_digest`, `tf_digest`) need exact byte/sorting definitions so two implementations compute identical hashes.

### 3. Major — Red Button Semantics (`120 ms` Auto-Trip vs `500 ms` Fetch Abort) & `ACTIVE_APPLY_PHASES` Omitting `AWAITING_HUMAN`
* **Affected Scope:** Problem statement, `G2`, `CUJ 1`, `CUJ 2`, `§7.3`, `§8`.
* **Discrepancy Description & Rationale:** Clarify `120 ms` (Preset C harness auto-trip delay) vs `500 ms` (in-flight Vertex abort SLA), define `red_button_generation` increment rules, add `AWAITING_HUMAN` to `ACTIVE_APPLY_PHASES`, and remove terminal `SAGA_ROLLED_BACK` from blocking later edits.

### 4. Major — Preset A/B/D CEL Expressions & Parity Helpers (`commitMatches`, `POOL_PATTERN`, `shaListed`) Not Self-Contained
* **Affected Scope:** Preset A/B/D policies, `CUJ 1`, `§§4 & 6`, `Items 8 & 13`.
* **Discrepancy Description & Rationale:** Full Preset A and D CEL expressions/templates and Preset B candidate-only forever-human action placement need to be written inline so a fresh reader can reconstruct parity without reading legacy code.

### 5. Major — Five-Boundary Diagram Box Numbers (`1..5`) vs Ring Labels (`Ring 1..3`) Collide
* **Affected Scope:** Diagram (`L89–130`) and stack table (`L144`).
* **Discrepancy Description & Rationale:** Box 2 is the Temporal V8 Isolate while Box 3 is Ring 2 (`src/runtime/`), making `"Boundary 2 / Ring 2"` ambiguous.

### 6. Major — Temporal Saga Reject/Timeout Terminal Phases, Canary Comparator & Compose `TEMPORAL_ADDRESS`
* **Affected Scope:** `§8`, `Item 11`, `CUJ 1`, `Item 15`.
* **Discrepancy Description & Rationale:** Specify `REJECTED_BY_HUMAN` on `rejectSignal`, `HANDOFF_FAILED` on `24h` timeout, numeric canary comparator/interval, `TEMPORAL_ADDRESS=temporal:7233` in default Compose, and `cartographySyncWorkflow` schedule/trigger.

### 7. Major — `scopedEnv` vs `instanceEnv` Definition & `agents/packed/*` Importing `defineDomainSpecialist`
* **Affected Scope:** Ring 1 box (`L101–105`), `L175, 277, 411`, `Item 10`.
* **Discrepancy Description & Rationale:** Define `scopedEnv` vs `instanceEnv`, and allow `agents/packed/*` to import `../../src/agent-pkg/agents/defineDomainSpecialist.ts` (or place the pure helper in `src/contracts/` / `@standardagents/spec` wrapper) so the Ring 1 allowlist and Item 10 agree.

### 8. Major — `literals.ts` Array Members & Three Built-In Specialist IDs Not Listed Verbatim
* **Affected Scope:** `Item 2`, Problem #2, `Item 10`.
* **Discrepancy Description & Rationale:** List all members of `REVERSIBLE_ACTION_CLASSES`, `INCIDENT_PHASES`, `CANONICAL_ALIAS_KEYS`, `CAUSAL_EDGE_KINDS`, `KNOWN_SPECIALIST_IDS` (`telemetry_k8s`, `change_ast`, `ops_jira_governance`), and `KNOWN_SYMPTOM_METRICS`.

### 9. Major — Pre-Computed Canonical Spine vs Live `duckpgq` Hop Stepper (`3..8`)
* **Affected Scope:** `§2`, `CUJ 2`, `§9`, `Item 16`.
* **Discrepancy Description & Rationale:** Clarify how the canvas hop stepper (`1..8`, default `3`) slices or queries paths deterministically without re-introducing `ANY SHORTEST` tie-break drift.

### 10. Major — Host `npm test` Without Docker vs Linux `/usr/local/bin/hcledit` Binary
* **Affected Scope:** Backward-compatibility NFR (`L282`), `Item 15`, `Item 16`.
* **Discrepancy Description & Rationale:** Specify `HCL_EDIT_BIN` / host binary resolution or fixture fallback when running `npm test` on macOS/CI outside Docker.

### 11. Major — `_eu` -> `sre_loop_hybrid` Mapping & Gemini Frontier Regional Quota Bucket
* **Affected Scope:** `G2`, `§3.3`, `Item 10`.
* **Discrepancy Description & Rationale:** State explicitly that `_eu` backs `sre_loop_hybrid`, define `"3-mode session"` (`Small + Hybrid + Frontier` concurrent run), and name Gemini's quota bucket (`global` / `us-central1`).

### 12. Major — `policyEngine.ts` Dynamic Tuple Consumption Clarification
* **Affected Scope:** `Item 8` (`L370`).
* **Discrepancy Description & Rationale:** Clarify that `policyEngine.ts` already builds `new Set(FOREVER_HUMAN_ACTION_CLASSES)` dynamically from `schemas.ts`, which is why appending `'patch_terraform_resource'` requires zero `policyEngine.ts` edits.

### 13–16. Nits — Cartography Glosses, `sideA.subagents` / `gate3_canary_status`, Webhook Signed Bytes, and `GraphQueryEnvelope` Fields
* Briefly gloss Cartography `intel.ontology` / `MatchLinks` / `update_tag`, `sideA.subagents`, legacy `gate3_canary_status: 'not_run_poc'`, exact signed webhook payloads + rate limits, plain inline assertion strings (no regex backslashes), and `GraphQueryEnvelope<T>` fields.

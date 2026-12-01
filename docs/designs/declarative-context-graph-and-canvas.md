# DuckDB 2.0 Unified Context Graph, CNCF Cartography, Composable Standard Agents & Temporal Saga

*   **Author:** Swami (`swami086`)
*   **Status:** Proposed
*   **Remediation:** EGM resolve `C-B1`–`C-B7`, `C-M1`–`C-M6`, `C-N1`–`C-N4` applied 2026-11-12 against Torbit `bf9f24f113ffe99f1c90cb2b49096f3d9525e30e`
*   **Date:** 2026-11-12

--------------------------------------------------------------------------------

## Overview

`sre-standard-agent-demo` runs a five-stage governed incident response loop (`STAGE_1_DETECTED -> STAGE_2_INVESTIGATING -> STAGE_3_PROPOSING -> STAGE_4_VALIDATING -> STAGE_5_POLICY_EVAL / AWAITING_HUMAN`) built on Standard Agent Specification v0.2.0 (`@standardagents/spec` `0.45.4`) and a DuckDB 2.0 context graph (`@duckdb/node-api` `2.0.0-r.1`).

This design replaces single-scenario TypeScript hardcoding and custom infrastructure plumbing with a unified, data-driven SRE control plane built on maintained CNCF and open-source components:

1.  **DuckDB 2.0 Unified Context Graph Hub (`duckpgq` `1.0.0` + `otlp` `0.8.0` + Immutable Parquet Generations):** Converges code abstract syntax trees (ASTs, `orbit.*`), multi-cloud/Kubernetes/source-control assets (`ops.*` exported from **CNCF Cartography `0.144.0`** + `neo4j:5.26.33` APOC Core), cleansed OpenTelemetry traces/metrics/logs (**CNCF OpenTelemetry Collector Contrib**), **CNCF `cloudevents` (`10.0.0`)** delta webhooks, and HashiCorp Configuration Language (HCL) `.tf` attributes (**`minamijoyo/hcledit` `v0.2.19`**) into one read-only DuckDB query hub. Causal paths are computed once per snapshot generation and stored; readers slice that stored path from 1 to 8 hops. Sessions set `memory_limit = '256MB'`.
2.  **Composable Standard Agents Tier (`@standardagents/spec` + `@modelcontextprotocol/sdk` `1.32.2`):** Enables platform teams to drop self-contained `PackedExports` specialist packages into `agents/packed/<pkg>/` and attach allowlisted read-only `mcp:*` servers with zero edits to the stage coordinator, while keeping all Vertex QPM/TPM/token ceilings and compiled Stage 5 safety gates enforced.
3.  **Declarative Governance (`yaml` `2.9.1` + `@marcbachmann/cel-js` `8.0.0`) & Connected Estate Canvas (`cytoscape` `3.35.0` + `cytoscape-dagre` `4.1.0`):** Separates scenario snapshots (`kind: ScenarioPack`) from reusable correlation, webhook mapping, and Gate 1 CEL capacity rules (`kind: Policy`), and renders `{1,8}`-hop causal lineage and `.tf` Change Sets (`diff` `9.0.0`) in the browser Console.
4.  **Post-Stage-5 Temporal Remediation Saga (`@temporalio/*` `1.25.0`):** Hands off approved remediation candidates at `AWAITING_HUMAN` to a durable Temporal workflow (`remediationSagaWorkflow`) covering `24h` human Signal waits, pre-actuation drift re-checks, comment-preserving `hcledit` `.tf` updates, DuckDB `otlp` canary verification, and automatic pre-image byte rollback on regression or Red Button (`kill_switch`) abort—while keeping zero-credential offline Demo/CI mode fast when live connectors or external Temporal servers are disabled.

Phases 1–4 deliver that control plane on the two-container baseline (`sre-agent-runtime` + `duckdb-context-graph`): data-driven Gate 1 and plug-in agents, with package-root `npm test` server-less while `TEMPORAL_ADDRESS` is unset. Phases 5–6 add Compose `temporal` (`TEMPORAL_ADDRESS=temporal:7233` on `sre-agent-runtime`) and `--profile live-connectors`. Host tests resolve `hcledit` as `process.env.HCL_EDIT_BIN ?? '/usr/local/bin/hcledit'` (release tarball `https://github.com/minamijoyo/hcledit/releases/download/v0.2.19/hcledit_0.2.19_linux_${TARGETARCH}.tar.gz`). When `NODE_TEST_CONTEXT` is set and that binary is absent, `HclEditPatcher` uses a scalar-assignment fixture adapter; a missing binary outside the test runner throws.

## The Problem

Today, `sre-standard-agent-demo` proves governed multi-agent incident triage on a fixed scenario (**Preset A**: `checkout-service` PgBouncer connection exhaustion after `MAX_POOL_SIZE` changes from `40` to `80`), alongside **Preset B** (forever-human gating on stateful DB and IAM changes) and **Preset C** (`120 ms` Red Button `kill_switch` emergency abort). Five architectural gaps block real multi-team and multi-service adoption:

1.  **Hardcoded Scenario Math and Closed Vocabularies:** `Gate1Validator` embeds PgBouncer connection arithmetic, commit SHAs (`sha_417`, `sha_418`), and Jira IDs (`jira:PLAT-1092`) in TypeScript, while `SymptomMetricSchema` and `SpecialistIdSchema` reject metrics or specialists outside Preset A. Onboarding a new service or Terraform resource requires modifying, rebuilding, and redeploying control-plane TypeScript.
2.  **Non-Composable Specialist Layer:** `loadSpecPackage.ts` loads one fixed module (`src/agent-pkg/index.ts`), drops packaged hooks/prompts/tools, and hardcodes three specialist relationships at four sites in `sreHandlers.ts` (`spawnSpecialists` line 107, `recordChildHandoff` line 139, `allSpecialistsSettled` line 176, `collectFindings` line 184). Customers cannot plug in domain specialists (such as a Redis/Terraform investigator or read-only Grafana MCP tools) without forking coordinator code.
3.  **Siloed or Hand-Rolled Multi-Source Ingestion & 2-Hop Blindness:** Real incidents span 5 to 7 hops (`Alert -> Service -> K8sWorkload -> Deployment -> GitHubPR -> AST Symbol / .tf Resource -> Policy`). Stopping graph walks at 2 hops hides root causes, while building custom cloud/SCM connectors, custom HCL parsers, and custom OTLP/redaction pipelines duplicates mature CNCF tooling—or, if left in separate Neo4j and Prometheus stores, fractures the Context Graph into disconnected silos.
4.  **No Visual Estate Lineage or Safe `.tf` Writeback:** Operators only see text event logs; they cannot inspect end-to-end dependency blast radius on a visual graph, preview Gate 1 CEL qualification on a staged `.tf` change, or write comment-preserving `.tf` updates.
5.  **In-Memory Post-Approval Fragility:** Once Stage 5 parks at `AWAITING_HUMAN`, waiting hours for human approval, re-verifying infrastructure drift, applying a `.tf` patch, watching canary metrics, and rolling back on regression cannot survive process restarts when held in ephemeral Node memory.

## Goals

*   **G1 — Unified DuckDB 2.0 Context Graph Hub (`duckpgq` + `otlp` + Parquet Generations):** Converge Torbit code ASTs (`orbit.*`), CNCF Cartography multi-cloud/K8s/SCM assets (`ops.*`), cleansed OTel Collector traces/metrics/logs (`otlp` `0.8.0`), CloudEvents v1.0 webhooks, and `hcledit` `.tf` attributes into DuckDB 2.0 (`duckpgq` `1.0.0` `{1,8}`-hop causal paths over edge-closed, hub-filtered tables), supporting zero-credential offline Demo/CI mode by default and `--profile live-connectors` / `--profile grafana-mcp` for live CNCF ingestion.
*   **G2 — Composable Standard Agents Plug-In Tier & Fail-Closed Model Context Protocol (MCP):** Support drop-in `PackedExports` specialist packages under `agents/packed/<pkg>/` (with 3-tier `_small` / `_eu` / `_frontier` fan-out, strict per-agent tool scoping, spec-compliant hooks, isolated MCP child environments via `config/mcp-allowlist.json`, and `{ context_capsule, pack_slice }` thread arguments) under existing Vertex regional queries-per-minute (QPM) / tokens-per-minute (TPM), call, token, and `500 ms` Red Button abort ceilings.
*   **G3 — Declarative `ScenarioPack` & `Policy` YAML with Byte-for-Byte Preset A/B/C Parity:** Express scenario snapshots (`ScenarioPack`) and reusable webhook mappings, correlation rules, and Gate 1 Common Expression Language (CEL) invariants (`Policy` via `yaml` `2.9.1` and `@marcbachmann/cel-js` `8.0.0`) in multi-document YAML (`sre.shipyard.io/v1alpha1`), preserving all existing test assertions for Presets A, B, and C while shipping **Preset D** (`cart-service` Redis memory ceiling & `.tf` drift with plugged-in `standardagent-redis-tf`) with zero coordinator edits.
*   **G4 — Pre-Graph Webhook Cleansing, CloudEvents 1.0 Normalization & Health Visibility:** Verify per-vendor webhook signatures (`@octokit/webhooks-methods` `6.0.0`, GitLab, PagerDuty, Grafana), scrub secrets, project payloads into CNCF `cloudevents` (`10.0.0`), canonicalize declared repo/SHA/Kubernetes quantity fields, quarantine invalid payloads (`422` + Console **Ingest & Sync Health Drawer**), and isolate in-flight runs via pinned snapshot generations.
*   **G5 — Connected Estate Canvas & Comment-Preserving `hcledit` `.tf` Patching:** Render stored `{1,8}`-hop causal subgraphs in the Console (`cytoscape` `3.35.0` + `cytoscape-dagre` `4.1.0`) with a hop stepper (`1..8`, default `3`), trace cohort/exemplar inspection, live Gate 1 CEL qualification badges, `diff` (`9.0.0`) unified previews, and tarball-verified `hcledit` (`v0.2.19`) `.tf` updates.
*   **G6 — Post-Stage-5 Temporal Remediation Saga & Sync Scheduling:** Run `SpecHost` for Stages 1–5 and hand off `AWAITING_HUMAN` approvals to Temporal (`@temporalio/*` `1.25.0`, `remediationSagaWorkflow` on `sre-remediation` and `cartographySyncWorkflow` on `cartography-sync`), executing drift re-checks, pre-image-backed `hcledit` apply, DuckDB `otlp` canary verification, and atomic byte-rename undo—while keeping existing `npm test` suites server-less when `TEMPORAL_ADDRESS` is unset.

## Non-Goals

*   **NG1 — Starting Heavy Connectors in Default Local Compose or 1 GiB Cloud Run Pods:** Neo4j, Cartography, `ingestion-worker`, OTel Collector, and optional Grafana LGTM run only under explicit Docker Compose profiles (`live-connectors` / `grafana-mcp`), never in default `npm test` or 1 GiB Cloud Run containers.
*   **NG2 — Sharing Cloud/SCM Credentials or Neo4j Bolt with `sre-agent-runtime`:** Cloud, Kubernetes, and SCM API credentials remain quarantined inside the isolated `ingestion` Docker network; Ring 1 specialists and `sre-agent-runtime` hold zero cluster credentials and read DuckDB snapshots only.
*   **NG3 — Weakening `FOREVER_HUMAN_ACTION_CLASSES` or Fail-Open MCP Tools:** YAML manifests and plugged-in packages cannot remove actions from compiled `FOREVER_HUMAN_ACTION_CLASSES` (`modify_stateful_db_config`, `modify_iam_policy`, `delete_storage`, `modify_network_acl`, `patch_terraform_resource`) or attach unallowlisted/mutating MCP tools to Ring 1 specialists.
*   **NG4 — Duplicating Stages 1–5 Inside Temporal Workflows or Scanning Un-Rotated Open OTLP Files:** Stages 1–5 execute exclusively in `SpecHost`; DuckDB `otlp` reads only sealed/rotated `< 49 MB` collector JSON files or seeded Parquet fixtures.

## Open Questions

None. All architectural boundaries, OSS versions, Compose profiles, and safety invariants were resolved and verified across six Goldfish review rounds in [`concepts_brief.md`](../../concepts_brief.md).

## Critical User Journeys (CUJs)

### CUJ 1: Zero-Coordinator-Edit Onboarding & Durable Remediation of Preset D (`Redis Memory Ceiling & .tf Drift`)

*   **Given**: Default `docker compose up` is running (`sre-agent-runtime`, `duckdb-context-graph`, and loopback `temporal server start-dev`) with `scenarios/preset-d-terraform-redis.yaml` (`ScenarioPack` + `redis-memory-ceiling` `Policy`), `hcledit fmt`-normalized `infra/redis.tf` (`maxmemory_mb = 4096`, `reserved_system_mb = 512`), and plugged-in specialist package `agents/packed/standardagent-redis-tf` (`redis_tf_specialist`). `svc:cart-service` runs at `current_replicas = 4` on `deploy:sha_502` (`CACHE_BUFFER_MB = 1024`, up from `sha_501 = 512`).
*   **When**: An operator clicks **Preset D · Redis TF Drift** in the Console (or posts the Preset D incident webhook).
*   **Then**:
    1.  **Stage 1 (`STAGE_1_DETECTED`):** The Console renders the correlated causal chain linking `GitHub PR #502 -> deploy:sha_502 -> svc:cart-service -> tf:google_redis_instance.cart_cache -> OTel redis.evicted_keys_per_sec` over a pinned DuckDB snapshot generation.
    2.  **Stage 2 (`STAGE_2_INVESTIGATING`):** `SpecHost` fans out the three built-in specialists plus `redis_tf_specialist` using `{ context_capsule, pack_slice }`; canvas nodes pulse as specialists inspect `{1,8}`-hop lineage, trace attribute shifts, and `infra/redis.tf`.
    3.  **Stage 3 & 4 (`STAGE_3_PROPOSING` -> `STAGE_4_VALIDATING`):** `Gate1Validator` evaluates `effective_replicas * effective_buffer_mb + reserved_system_mb <= effective_ceiling`:
        *   `scale_out (candidate_replicas=6, sha_502)` fails (`6 * 1024 + 512 = 6656 > 4096` -> `GATE_FAILED`).
        *   `rollback_stateless_deploy (current_replicas=4, to_sha=sha_501)` passes (`4 * 512 + 512 = 2560 <= 4096` -> `GATE_PASSED`).
        *   `patch_terraform_resource (current_replicas=4, sha_502, maxmemory_mb=8192)` passes (`4 * 1024 + 512 = 4608 <= 8192` -> `GATE_PASSED`).
    4.  **Stage 5 & Temporal Saga (`AWAITING_HUMAN` -> `remediationSagaWorkflow`):** Stage 5 parks `patch_terraform_resource` (`FOREVER_HUMAN_ACTION_CLASSES`) at `AWAITING_HUMAN` and starts `remediationSagaWorkflow` (`sre-remediation` queue). When the operator clicks **Approve Remediation** in the Console, Temporal Signals the workflow, re-verifies `context_snapshot_hash`, Red Button `red_button_generation`, and Gate 1 CEL via `ControlPlanePort`, `fsync`s a sibling backup of `infra/redis.tf`, applies `/usr/local/bin/hcledit attribute set` (`maxmemory_mb = 8192`) with comments preserved, runs the canary watch on `redis.evicted_keys_per_sec`, and closes at `SYMPTOM_VERIFIED_CLOSED` (or atomically renames the pre-image bytes back to `SAGA_ROLLED_BACK` if the canary regresses or the Console **Red Button (`kill_switch`)** is tripped).

### CUJ 2: Interactive Connected Estate Canvas Inspection & Guarded `.tf` Change Set

*   **Given**: An operator opens the **Connected Estate Canvas** in the Console.
*   **When**: The operator clicks `tf:google_redis_instance.cart_cache` (or `svc:checkout-service`), adjusts the hop stepper (`1..8`, default `3`), and edits a `.tf`-backed attribute (`replicas = 6` vs `maxmemory_mb = 8192`) in the right-hand Split-Pane Inspector.
*   **Then**:
    1.  The canvas slices the publish-time `ops.causal_paths` row for that root/target pair to the selected hop count. It does not run `ANY SHORTEST` again. Off-path nodes dim. Container hubs (`VPC`, `Cluster`, `Namespace`) stay in `ops.graph_nodes` and render collapsed.
    2.  Staging an invalid value (`replicas = 6` against PgBouncer ceiling `200`) triggers `POST /api/context-graph/terraform/preview-patch` and marks the Change Set **Red (`QUALIFICATION FAILED: 520 > 200`)**, blocking apply.
    3.  Staging a valid value (`maxmemory_mb = 8192`) marks the Change Set **Green (`QUALIFIED`)** and displays the `diff` unified patch with surrounding `#` / `//` / `/* */` comments preserved.
    4.  Committing via `POST /api/context-graph/terraform/apply-patch` enforces Bearer auth, Red Button `ARMED`, Gate 1 `GATE_PASSED`, `pathGuard.ts` (`infra/*.tf` only), and `409 RUN_IN_FLIGHT` while any run is in `ACTIVE_APPLY_PHASES` (includes `AWAITING_HUMAN`; excludes terminal `SAGA_ROLLED_BACK` and `SYMPTOM_VERIFIED_CLOSED`). A finished rollback does not block a later edit. `.tf` bytes persist on Compose and VM volumes; a Cloud Run instance disk does not.

### CUJ 3: Live CNCF Cartography + OTel Collector Sync & Guarded Webhook Ingestion

*   **Given**: An operator runs `docker compose --profile live-connectors up` with read-only provider credentials mounted only in the `ingestion` network, while an incident Saga is parked at `AWAITING_HUMAN` on generation `gen_101`.
*   **When**: `cartographySyncWorkflow` (`cartography-sync` queue) completes a Cartography sync and a GitHub Actions / Jira webhook arrives on `POST /api/webhooks/ingest/:source`.
*   **Then**:
    1.  `ingestion-worker` holds the single publisher lease (`snapshots/PUBLISHER.lock`), exports quiet Neo4j APOC JSONL, translates Neo4j `elementId`s to Cartography `properties.id`, closes missing endpoints with `placeholderExternalNode`, and writes `ops.causal_paths` before it `fsync`s and atomically `rename`s `snapshots/gen_102/*.parquet`. Container kinds and degree `> 50` vertices stay in `ops.graph_nodes`. They are dropped only as intermediate relays, never when they are the path's root or target. `snapshots/CURRENT` advances. The parked Saga stays pinned to `gen_101`. New incidents read `gen_102`. Cartography `update_tag` mark-and-sweep does not run on this webhook delta.
    2.  Valid webhooks pass per-vendor signature verification, secret scrubbing, CloudEvents v1.0 CEL projection, and `ParseQuantity` coercion; malformed payloads return `422` and appear in the Console **Ingest & Sync Health Drawer** without affecting `kill_switch` state or active runs.

## Technical Plan (Architecture)

### 1. Five Execution Boundaries & Component Topology

To preserve portable Standard Agent definitions, deterministic Temporal V8 workflow replay, zero-LLM safety enforcement, and cluster-credential isolation, the system is partitioned into five strict execution boundaries:

```text
+-----------------------------------------------------------------------------------------------+
| B5. ISOLATED INGESTION (`docker compose --profile live-connectors` — `ingestion` network)     |
|  - cartography:0.144.0 (one-shot) -> neo4j:5.26.33 (baked APOC Core, /conf/apoc.conf, uid 7474)|
|  - ingestion-worker (queue `cartography-sync` only): export -> elementId map -> fsync + rename |
|  - otel-collector-contrib: otlpreceiver -> redaction -> OTTL -> spanmetrics -> <49 MB JSON     |
|  - Optional `--profile grafana-mcp`: otel-lgtm + mcp-grafana                                   |
+-------------------------------------------+---------------------------------------------------+
                                            | POSIX `snapshots/gen_<tag>/*.parquet`
                                            | + `snapshots/CURRENT` + rotated OTLP JSON
                                            v
+-----------------------------------------------------------------------------------------------+
| B3. RING 2: RUNTIME HOST, DUCKDB HUB & ACTIVITY WORKER (`../../src/runtime/`)                 |
|  - SpecHost (Stages 1-5) + fail-closed MCP (`../../config/mcp-allowlist.json`)                |
|  - DuckDB 2.0 Hub (`memory_limit = '256MB'`):                                                 |
|      * `DuckDBQuackGraphRepository` (`:9494`, `LOAD quack`, existing tests)                   |
|      * `DuckDBSnapshotGraphRepository` (`LOAD duckpgq; LOAD otlp;` per generation)            |
|  - Webhook edge (`401` when the vendor secret is unset) -> `ControlPlanePort`                 |
|  - Activity worker bound to queue `sre-remediation` only                                      |
+----------------------------+--------------------------------+---------------------------------+
                             | HTTP `/api/*`                  | Signal / Activity RPC
                             v                                v
+--------------------------------------------------+ +------------------------------------------+
| B1. RING 1 PACKAGES                              | | B2. TEMPORAL V8 ISOLATE                  |
| (`../../src/agent-pkg/`, `../../agents/packed/*`)| | (`../../src/workflows/`)                 |
| imports: `@standardagents/spec`, `zod`,          | | imports: `@temporalio/workflow`,         |
| `node:crypto`, `../../src/contracts/**`          | | `../../src/contracts/literals.ts`,       |
| no `host.package.tools` fallback                 | | `import type` Activity interfaces        |
| arguments: `{ context_capsule, pack_slice }`     | | bundle: `../../dist/workflow-bundle.js`  |
+--------------------------------------------------+ +------------------------------------------+
                             | ControlPlanePort
                             v
+-----------------------------------------------------------------------------------------------+
| B4. RING 3: DETERMINISTIC CONTROL PLANE (`../../src/control-plane/`)                          |
|  - `yaml@2.9.1` + `@marcbachmann/cel-js@8.0.0` + `HCL_EDIT_BIN` (`execFile`, `shell:false`)   |
|  - `pathGuard.ts` + `RuntimeStateStore` + compiled `FOREVER_HUMAN_ACTION_CLASSES`             |
+-----------------------------------------------------------------------------------------------+
WebUI (`../../web/`) calls B3 only. The Parquet arrow is B5 -> B3. It does not pass through B1.
```

#### Validated Open-Source Stack

| Subsystem | Package / Image (Version & License) | Boundary | Role |
| :--- | :--- | :--- | :--- |
| **Context Graph Engine** | `@duckdb/node-api` (`2.0.0-r.1`, MIT — DuckDB `v2.0.0`) + `duckpgq` (`1.0.0`, MIT) + `otlp` (`0.8.0`, MIT) | B3 | Build-baked extensions joining `orbit.*` ASTs, stored `ops.causal_paths`, OTLP views (`duration / 1000000.0`), and `.tf` state. |
| **Asset Discovery** | `ghcr.io/cartography-cncf/cartography` (`0.144.0`, Apache-2.0) + `neo4j` (`5.26.33`, APOC Core) | B5 (`live-connectors`) | 35+ modules. `intel.ontology` emits cross-asset semantics, `MatchLinks` joins nodes across modules, and `update_tag` mark-and-sweeps a full sync. Webhook deltas do not run `update_tag`. |
| **OTLP Stream Cleansing** | `otel/opentelemetry-collector-contrib` (Apache-2.0) + optional `grafana/otel-lgtm` & `grafana/mcp-grafana` (`grafana-mcp`) | B5 | `otlpreceiver` -> `redactionprocessor` -> `transformprocessor` -> `spanmetricsconnector` -> `< 49 MB` rotated JSON. |
| **CloudEvents & Webhook Auth** | `cloudevents` (`10.0.0`, Apache-2.0) + `@octokit/webhooks-methods` (`6.0.0`, MIT) | B3 / B4 | Per-vendor signature checks. Unset vendor secret returns `401`. |
| **Comment-Preserving `.tf` CLI** | `minamijoyo/hcledit` (`v0.2.19`, MIT — HashiCorp `hclwrite`) + `diff` (`9.0.0`, BSD-3-Clause) | B4 | `HCL_EDIT_BIN` binary (`block list`, `attribute get/set`, `fmt`) + `createTwoFilesPatch` diffs. |
| **Agent & MCP Protocol** | `@standardagents/spec` (`0.45.4`, MIT) + `@modelcontextprotocol/sdk` (`1.32.2`, MIT) | B1 / B3 | `PackedExports` plug-ins and fail-closed read-only `mcp:<server>/<tool>` execution. |
| **YAML & CEL Governance** | `yaml` (`2.9.1`, ISC) + `@marcbachmann/cel-js` (`8.0.0`, MIT) | B4 | Multi-doc `ScenarioPack`/`Policy` loader, Gate 1 CEL, webhook projection. |
| **Durable Workflows & Testing** | `@temporalio/{workflow,activity,client,worker}` (`1.25.0`, MIT) + `@temporalio/testing` (`1.25.0`, devDep) | B2 / B3 | One worker per queue. Loopback `temporal server start-dev`. `createTimeSkipping()` in tests. |
| **Connected Estate Canvas** | `cytoscape` (`3.35.0`, MIT, devDep) + `cytoscape-dagre` (`4.1.0`, MIT, devDep) | WebUI (`../../web/`) | Directed acyclic graph (DAG) render of a stored hop slice, collapsed compounds, and `.tf` Change Sets. |

### 2. DuckDB 2.0 Context Graph Hub, Stitcher Closure & Snapshot Isolation

1.  **Dual Repository Strategy (`ReadOnlyContextGraphPort`):**
    *   `ReadOnlyContextGraphPort` preserves all **8** existing required methods (`query_otel_error_spans`, `query_service_metrics_and_k8s`, `query_recent_deployments_and_prs`, `query_ci_pipeline_run`, `diff_orbit_symbol_across_commits`, `query_service_constraints_and_jira`, `read_operational_runbook`, and `getSnapshotMetadata()`) so existing test doubles compile without edits, and adds **5 optional (`?`) discovery/canvas methods**: `describe_graph_ontology`, `expand_node_neighborhood`, `inspect_linked_code_and_iac`, `query_trace_attribute_diff_and_exemplar`, and `get_topology_graph`.
    *   `DuckDBQuackGraphRepository` (`:9494` read-only Quack HTTP sidecar, `LOAD quack` only) remains unchanged for `../../tests/context-graph.test.ts`.
    *   `DuckDBSnapshotGraphRepository` opens a node-local DuckDB 2.0 session (`autoinstall_known_extensions = false`, `memory_limit = '256MB'`, `threads = 2`) over a pinned `snapshots/gen_<tag>/` directory (or seeded Preset A–D tables), running `LOAD duckpgq; LOAD otlp; SET active_grammar_extensions = ['duckpgq'];` on every connection before `CREATE OR REPLACE PROPERTY GRAPH`.
2.  **Stitcher Physical Schema, Edge Closure & Supernode Pre-Filtering:**
    *   Each `snapshots/gen_<tag>/` preserves the `../../scripts/seed-context-graph.sql` columns. `ops.graph_nodes` `NOT NULL`: `node_id`, `node_kind`, `source_system`, `title`, `status`, `updated_at`, `attributes_json`. Nullable: `repo_slug`, `commit_sha`, `file_path`, `symbol_fqn`. `ops.graph_edges` `NOT NULL`: `edge_id`, `source_node_id`, `edge_kind`, `target_node_id`, plus `weight` and `metadata_json`.
    *   In `--profile live-connectors`, `neo4j:5.26.33` bakes the APOC Core jar from `$NEO4J_HOME/labs` into `/plugins` and `/conf/apoc.conf` (`apoc.export.file.enabled=true`, `apoc.import.file.enabled=false`). After one-shot `cartography` exits and Neo4j has zero active write transactions, `apoc.export.json.all` writes mixed `node`/`relationship` JSONL into `/var/lib/neo4j/import` (`uid 7474`, mounted read-only into `ingestion-worker` `uid 1000`).
    *   One publisher lease (`snapshots/PUBLISHER.lock` inside `parquetStitcher.ts`) is the only writer. ScenarioPack seed rows, `hcledit` `.tf` nodes, and cleansed webhook deltas all enter a generation through that lease. The Stitcher maps transient Neo4j `elementId`s (`start.id` / `end.id`) to Cartography `properties.id`, inserts `placeholderExternalNode` for named external endpoints, and asserts zero dangling edges (DuckPGQ `Constraint Error: Incomplete edge`).
    *   Hubs stay in `ops.graph_nodes`. `ops.causal_edges` copies an edge only when each endpoint is the path root, the path target, or neither a container kind (`VPC`, `Cluster`, `Namespace`, `placeholderExternalNode`) nor a vertex with degree `> 50`. Seed and target nodes are never dropped.
    *   `duckpgq` `1.0.0` `ANY SHORTEST {1,8}` tie-breaks non-deterministically, so publish does not store that path. Over the filtered `ops.causal_edges`, a node-local `WITH RECURSIVE` walk (hop cap 8) keeps the lexicographically smallest `path_node_ids` among shortest paths and inserts `ops.causal_paths(generation_id, root_node_id, target_node_id, hop_count, path_node_ids, path_edge_ids)`. Capsules, `expand_node_neighborhood`, and the hop stepper `SELECT` and slice that row (`path_node_ids` prefix, `<= 60` nodes). They do not call `GRAPH_TABLE` at request time. Quack HTTP stays free of `WITH RECURSIVE`.
    *   Generations publish via same-filesystem temp-dir write -> `fsync` files + temp dir -> `rename(2)` to `snapshots/gen_<tag>/` -> `fsync` parent -> update `snapshots/CURRENT`, pruning unpinned generations beyond `5` (`<= 500 MB` disk cap).
3.  **OTLP Views & Trace Cohort/Exemplar Inspection:**
    *   `otel-collector-contrib` writes uncompressed OTLP JSON (`format: json`, `rotation.max_megabytes: 49`). `duckdb-otlp` `0.8.0` exposes span length as `duration` in nanoseconds. The view is `CAST(duration AS DOUBLE) / 1000000.0 AS duration_ms` plus `deployment_sha` and `status_code`. Canary reads use `read_otlp_metrics_gauge` or `read_otlp_metrics_sum`. Pass means a non-null sample exists and `post_apply <= threshold`. A missing sample fails closed.
    *   `query_trace_attribute_diff_and_exemplar` (`<= 2 KB`) supports `deploy_sha` (two distinct SHAs), `time_window` (pre-onset vs. anomaly window when drift/spikes have no new SHA), and `single_cohort_summary` (Preset A seed), returning top shifted attributes and up to `3` error exemplar critical-path span chains.
4.  **Composite `context_snapshot_hash` & Per-Run Scoped Views:**
    *   `context_snapshot_hash` is lowercase hex SHA-256 of UTF-8 canonical JSON: object keys sorted at every depth, no insignificant whitespace, arrays of nodes sorted by `node_id` and edges by `edge_id`, integers in decimal without leading zeros. The object is `{ commit_shas, generation_id, manifest_bundle_digest, node_edge_digest, plugin_and_allowlist_digest, tf_digest }`. Each inner digest is SHA-256 of that same encoding of its component bytes. `ContextSnapshotMetadata` exposes the hash. Test fixtures may still pass a caller-supplied hash.
    *   `openGraph()` in `../../src/server.ts` (today Quack-only at line 41) selects in this order: `CONTEXT_GRAPH_SNAPSHOT_DIR` opens `DuckDBSnapshotGraphRepository`; else `CONTEXT_GRAPH_QUACK_URL` or `QUACK_URL` opens `DuckDBQuackGraphRepository`; else it returns undefined and tests inject doubles.
    *   At run start, `httpWsServer` writes `runs.generation_id` and binds the run to a `ReadOnlyContextGraphPort` view of that generation. Later publishes advance `snapshots/CURRENT` for new runs only. Run retention skips a row while its Saga is open. Ingest tables share `./data/runtime_state.sqlite` and are written outside the `kill_switch` `BEGIN IMMEDIATE` transaction (`runtimeStateStore.ts` migrate at the `runs` DDL, transaction at line 686).

### 3. Composable Standard Agents Tier, Fail-Closed MCP & Quota Guardrails

1.  **Multi-Package `PackedExports` Discovery (`loadSpecPackages`):**
    *   Scans `../../src/agent-pkg` plus `../../agents/packed/*/index.ts`, stamping `PackageSignature` (`__package`), enforcing `parseQualifiedName` and `isVisibleInNamespace`, and updating both `SpecHost` and `GET /api/runtime/agents`. Hook dispatch keeps the arities already implemented in `../../src/agent-pkg/hooks/sreHooks.ts`: `audit_tool_started` `(state, toolCall, progress)` at line 81 (`tool_call_started`), `audit_tool_done` `(state, toolCall, toolResult)` at line 93 (`tool_call_done`), `sanitize_untrusted_strings` `(state, toolCall, toolResult)` at line 105 (`before_store_tool_result`), `cap_specialist_history` `(state, messages)` (`filter_messages`). SpecHost does not widen these to a single `(state, toolCall, toolResult, context)` signature.
    *   `defineDomainSpecialist({ specialistId, description, instructions, tools })` is exported from `../../src/agent-pkg/agents/sreAgents.ts` beside the existing `specialistAgent()` (line 10) and reuses that helper for `_small` (`us-central1` Mistral), `_eu` (`europe-west4` Mistral), and `_frontier` (Gemini). `agents/packed/*` may import it. `spawnSpecialists`, the `knownSpecialist` check inside `recordChildHandoff`, `allSpecialistsSettled`, and `collectFindings` all iterate the loaded entry agent's `sideA.subagents` instead of the hardcoded `SPECIALIST_RELATIONSHIPS` array. `candidateFromFinding` (line 199) keeps the Preset A fallback strings when `pack_slice` is absent: rollback undo `kubectl rollout undo deployment/checkout-service`, otherwise `kubectl scale deployment/checkout-service --replicas=3`; `scale_out` metric `db.client.connections.wait_ms`, otherwise `pgbouncer.active_clients`.
    *   `SpecialistIdSchema` widens to `z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)` (preserving `KNOWN_SPECIALIST_IDS`), while `agent_name` carries the qualified `{packageId}/{agentName}`.
2.  **Strict Per-Agent Tool Scoping, Fail-Closed MCP & Context Capsule:**
    *   `SpecHost.executeToolCall` deletes the global `this.host.package.tools` fallback: an agent can invoke only tools listed on its own prompt/agent (`inspect_linked_code_and_iac` is attached to `change_ast` and opted-in infra specialists such as `redis_tf_specialist` only).
    *   `mcp:<server>/<tool>` callables resolve via `@modelcontextprotocol/sdk` (`1.32.2`) fail-closed against `../../config/mcp-allowlist.json`. Shape: `{ "servers": [{ "name", "transport": "stdio", "command", "args", "env": ["GRAFANA_URL"], "tools": ["grafana/search_dashboards"] }] }`. `env` is a name allowlist copied from the parent. The child never receives `process.env`, `QUACK_TOKEN`, or cloud credentials. Results are capped at `<= 8 KB` and passed through `sanitize_untrusted_strings`. A tool absent from `tools` is denied.
    *   `SpecHost.createSubagent` merges `{ ...this.args, ...childArgs }` and injects `arguments: { context_capsule, pack_slice }`. `causal_spine_subgraph` is the stored `ops.causal_paths` slice (`<= 60` nodes / `<= 8 KB`), not a fresh walk. `pack_slice` is plain JSON `events` + `specialistFindings` so Ring 1 `candidateFromFinding` derives `symptom_metric` and `predeclared_undo_command` without importing `yaml`. `scopedEnv` (`specHost.ts` thread secret bag, line 98) holds `DEMO_BEARER_TOKEN`. `instanceEnv` (method at line 884, used by `sreHandlers.ts` line 55) reads host values such as `CONTROL_PLANE_BASE_URL` and `CONTEXT_SNAPSHOT_HASH`. Neither map is copied into thread `arguments`.
    *   When `pack_slice.specialistFindings[relationship]` exists, `createSubagent` validates it via `SpecialistFindingSchema` and skips `runPrompt`. `MOCK_VERTEX=1` replay calls `selectGoldenTrace(traces, modelDefinition, relationship?)` (`vertexFetch.ts` line 194). Callers are `replayResult` (line 220) and `replayGemini` (`vertexGeminiProvider.ts` line 223). Match order: `(relationship, model_definition)`, then `model_definition`, then `traces[0]`. `../../scripts/golden-traces.json` gains an optional `relationship` field on each trace.
3.  **Vertex Regional Quota, Cost & Abort Guardrails:**
    *   One entry loop per session (`sre_loop_small`, `sre_loop_hybrid`, or `sre_loop_frontier`), not three loops at once. Built-in and plugged-in specialists share the buckets already defined as `MISTRAL_QPM_LIMIT` (`45`) and `MISTRAL_TPM_LIMIT` (`160_000`) in `vertexFetch.ts` lines 11–12, and `COST_CEILING_CALLS` (`14`) / `COST_CEILING_TOKENS` (`55_000`) in `telemetryCollector.ts` lines 15–16. Gemini uses `quotaLimits()` (`telemetryCollector.ts` line 127). Max `2` concurrent sessions. A second `429` falls back to `recorded_vertex_replay`. Red Button abort stays `<= 500 ms`. Preset C's `killSwitchAfterMs: 120` is the harness auto-trip delay, separate from that abort.

### 4. Declarative `ScenarioPack` & `Policy` Schemas (`sre.shipyard.io/v1alpha1`)

Two non-overlapping YAML kinds—bundled in one `---` file (`../../scenarios/*.yaml`) or split across `../../policies/*.yaml` and `../../scenarios/*.yaml`—are parsed with `parseAllDocuments(yamlText, { lineCounter })` (`yaml` `2.9.1`):

1.  **`kind: ScenarioPack` (State Instances Only):** Declares `metadata: { id, label, serviceNodeId, policyRefs }`, `spec.killSwitchAfterMs?: number`, `spec.terraformFiles[]` (`infra/*.tf` paths), `spec.nodes[]` (including `title` and `aliases`), `spec.edges[]`, `spec.codeDefinitions[]` (`fqn`, `fromCommit`, `toCommit` with `valueLiteral`), `spec.events[]` (`NormalizedEvent` records), and `spec.specialistFindings`. Rejects any manifest containing `spec.foreverHuman`, `spec.actionClasses`, or `spec.reversibleActionClasses`.
2.  **`kind: Policy` (Reusable Rules Only):** Declares `spec.ingestMappings[]` (optional per-vendor webhook CEL projections), `spec.correlate` (`temporalWindowSeconds`, `maxGraphHops <= 8`, `sourceEventKinds`, `targetEventKinds`), and `spec.gate1` (`matchActions`, `targetNodeKind` / `targetNodeIdPrefix`, `bindings`, ordered `variables[]`, `invariant`, `citation_id`, `passTemplate`, `failTemplate`).
3.  **Three Deterministic Join Keys:** (a) shared `NormalizedEvent` (`eventKind`, `aliases`, `edges`, `attributes`) across static `ScenarioPack.events` and live `Policy.ingestMappings`; (b) Kubernetes-style `targetNodeKind` / `action_classes` selector (never keyed to `preset_id`); and (c) load-time `policyRefs` referential check failing boot on missing policies or unresolved CEL bindings.
4.  **Built-In Scenario Registry:**
    *   `preset_a` (`../../scenarios/preset-a-pgbouncer.yaml`): `checkout-service` policy `pgbouncer-connection-ceiling`. Detail substrings the existing tests assert, as plain strings: `"6 * 80 + 40 = 520 > 200"`, `"1 * 80 + 40 = 120 <= 200"`, `"3 * 40 + 40 = 160 <= 200"`, `"jira:PLAT-1092"`. Full CEL is in Item 13.
    *   `preset_b` (`../../scenarios/preset-b-stateful-iam.yaml`): no capacity `spec.gate1`. `modify_stateful_db_config` and `modify_iam_policy` live only on `specialistFindings` candidates. Gate 1 takes the existing `validateSyntaxOnly` path (`gate1Validator.ts` line 312). Stage 5 returns `FOREVER_HUMAN_REQUIRE_HUMAN`. The manifest has no `spec.foreverHuman`.
    *   `preset_c` (`../../scenarios/preset-c-kill-switch.yaml`): Preset A incident with `spec.killSwitchAfterMs: 120`.
    *   `preset_d` (`../../scenarios/preset-d-terraform-redis.yaml`): `cart-service` (`current_replicas = 4`) + `../../infra/redis.tf` + `redis-memory-ceiling`. Full CEL is in Item 13.

### 5. Pre-Graph Webhook Cleansing Pipeline (`cloudevents` `10.0.0`)

`POST /api/webhooks/ingest/:source` in B3 enforces `10` requests/second per `:source` (`429` above that) and a `<= 256 KB` raw body cap (`413`). A missing vendor secret returns `401` and does not evaluate the body. Signature checks: GitHub raw-body HMAC via `@octokit/webhooks-methods` `6.0.0` plus `X-GitHub-Delivery` UUID; GitLab timing-safe compare of `X-Gitlab-Token` only; PagerDuty v3 multi-`v1=` HMAC; Grafana HMAC plus `300s` timestamp skew. The handler then calls `ControlPlanePort.ingestWebhookEvent` in B4.

1.  **Step 1 — Recursive Secret Scrubbing:** Strips sensitive key names (`token`, `password`, `authorization`, `api_key`, `secret`) and bearer/credential regex patterns on a cloned object before evaluation.
2.  **Step 2 — Per-Field CEL Projection -> CloudEvents v1.0:** Evaluates scalar expressions in a dedicated `Environment({ unlistedVariablesAreDyn: true, homogeneousAggregateLiterals: false, enableOptionalTypes: true })` (using `.?` and `"k" in raw`) and validates via `cloudevents` (`10.0.0`): `{ specversion: "1.0", id, source, type, time, subject, datacontenttype: "application/json", data: { eventKind, aliases, edges, attributes } }` (`time` strictly RFC 3339).
3.  **Step 3 — Declared-Field Canonicalizers:** Applies `canonicalizeVcsRepo` (lowercase, strip scheme/trailing `.git`/`/`), canonical 40-hex SHA-1 / 64-hex SHA-256 commit matching (short prefixes lookup-resolve only when uniquely matching one known commit in that repo and never touch 32-hex `trace_id`s), and Kubernetes `apimachinery` `ParseQuantity` (`Ki|Mi|Gi|Ti` binary vs `m|k|M|G` decimal -> integer MiB; unknown suffix -> quarantine `UNIT_SUFFIX_REJECTED`) strictly on fields declared in `Policy`.
4.  **Step 4 — Quarantine & Generation Staging:** DDL for `ingest_dedup` and `ingest_quarantine` lives in Item 7, in `./data/runtime_state.sqlite` (package root), outside `kill_switch` transactions. Caps are `5,000` dedup rows (24h TTL) and `1,000` quarantine rows. Invalid client pushes return `422`. Valid deltas publish through the Stitcher lease into the next generation and do not run Cartography `update_tag`.

### 6. Gate 1 CEL Evaluation Contract (`@marcbachmann/cel-js` `8.0.0`)

1.  **Load-Time & Runtime CEL Contract:** `new Gate1Validator()` stays zero-arg. `createControlPlane` (`controlPlaneFacade.ts` line 20) keeps `deps.gate1 ?? new Gate1Validator()` (line 21). The zero-arg constructor loads `scenarios/*.yaml` and selects a `Policy.spec.gate1` by `matchActions` plus target node. Tests may pass `{ registry }`. `Gate1Validator` uses `new Environment()`, registers normative variables (`action`, `current_sha`, `target_sha`, `patched_attr`, `citation_id` as `string`; `current_replicas`, `candidate_replicas`, `patched_value`, and numeric bindings as `int`), runs `env.check(expr)` at boot (`valid === false` rejects the manifest), and evaluates `variables[]` in YAML order followed by `invariant`. `gate3_canary_status` stays the literal `'not_run_poc'` on the Gate 1 result. The Saga canary is a later phase and does not overwrite that field. Activation integers pass as `bigint`; safe integer results normalize via `Number(val)`. Any CEL error, non-boolean invariant, missing binding, or `truncated === true` fails closed (`GATE_FAILED`).
2.  **Binding & Parity Rules:**
    *   Unused action parameters default to `candidate_replicas = 0`, `patched_attr = ''`, `patched_value = 0`, `target_sha = ''`.
    *   `workload_replicas` (`runtime_replicas ?? replicas`, never `tf_desired_replicas`) and `workload_sha` read `query_service_metrics_and_k8s` using the service's graph `title` (`checkout-service` / `cart-service`).
    *   `orbit_symbol_int` checks overlay `codeDefinitions` (`valueLiteral` matching `commit`) first, falling back to `diff_orbit_symbol_across_commits` and selecting `from_excerpt` vs `to_excerpt` via `commitMatches` + `POOL_PATTERN`.
    *   `constraint_attr` reads `query_service_constraints_and_jira` for `dbproxy:` nodes or the single matching `nodeKind` in the snapshot (`0` or `>1` matches -> `GATE_FAILED`).
    *   Preserves `shaListed`, `hasSchemaMigration`, `UNVERIFIED_ROLLBACK_RISKS`, and `validateSyntaxOnly` when no capacity CEL policy matches (Preset B).

### 7. Comment-Preserving `hcledit` `.tf` Engine & `pathGuard.ts`

1.  **Tarball-Verified Binary & `pathGuard.ts`:** Image build downloads `https://github.com/minamijoyo/hcledit/releases/download/v0.2.19/hcledit_0.2.19_linux_${TARGETARCH}.tar.gz` and verifies SHA-256 (`amd64`: `f95214bae776e9b6bb1406189e438aaa592332e8bb10640099b6fee80b7930a2`; `arm64`: `82787da77998b6cbc0816a20ac3e0752987ffae899dfba47e015dff1d2ae6f12`) before installing `/usr/local/bin/hcledit` (`0755`, root-owned). Runtime resolves `process.env.HCL_EDIT_BIN ?? '/usr/local/bin/hcledit'`. Under `NODE_TEST_CONTEXT`, a missing binary uses the scalar-assignment fixture adapter (one `name = <number>` line). Any other missing binary throws. `../../src/control-plane/pathGuard.ts` (`assertSafeWorkspacePath(filePath, demoRoot, mode)`) allows `read` under `infra/`, `scenarios/`, `policies/`, `agents/packed/`, and `config/mcp-allowlist.json`, and restricts `write` strictly to real files matching `infra/*.tf` (rejecting `..`, symlinks at any segment, `.tfstate`, and `.orbit/graph.duckdb`).
2.  **Preview & Pre-Image-Backed Apply (`ControlPlanePort`):** Checked-in `../../infra/*.tf` files are pre-formatted with `hcledit fmt` so `hclwrite.Format` introduces zero unrelated whitespace diffs while preserving `#`, `//`, and `/* */` comments. B4 invokes `execFile(bin, ..., { shell: false, env: { PATH: '/usr/local/bin:/usr/bin' } })` with validated `[A-Za-z_][A-Za-z0-9_.]*` addresses and scalar literals (no leading `-`), generates `createTwoFilesPatch` (`diff` `9.0.0`) previews, and `fsync`s a sibling pre-image copy prior to `attribute set`.
3.  **Direct Canvas Apply Gate (`POST /api/context-graph/terraform/apply-patch`):** Enforces `requireBearer`, Red Button `ARMED` (`409 RED_BUTTON_NOT_ARMED`), `expected_snapshot_hash` (`409 SNAPSHOT_MISMATCH`), and Gate 1 `GATE_PASSED` (`409 GATE_FAILED`). `409 RUN_IN_FLIGHT` when any run's phase is in `ACTIVE_APPLY_PHASES`: `STAGE_1_DETECTED`, `STAGE_2_INVESTIGATING`, `STAGE_3_PROPOSING`, `STAGE_4_VALIDATING`, `STAGE_5_POLICY_EVAL`, `AWAITING_HUMAN`, `RECHECK_RED_BUTTON_AND_SNAPSHOT`, `SIMULATED_ACTUATION`, `REMEDIATION_APPLYING`, `CANARY_VERIFYING`, `SAGA_COMPENSATING`. Terminal `SAGA_ROLLED_BACK` and `SYMPTOM_VERIFIED_CLOSED` are not in that list. `force_human_override` does not exist.

### 8. Post-Stage-5 Temporal Remediation Saga & Cartography Sync Workflow

1.  **Handoff at `AWAITING_HUMAN` (`remediationSagaWorkflow` on `sre-remediation`):**
    *   `SpecHost` + `sre_stage_coordinator` remain sole owner of Stages 1–5. When Stage 5 returns `require_human` and `TEMPORAL_ADDRESS` is set, `ControlPlaneFacade` starts `remediationSagaWorkflow` carrying `{ run_id, incident_id, candidate_id, proposal_hash, policy_hash, expected_snapshot_hash, expected_red_button_generation, patch_spec, pre_image_scalar, undo_spec }` (no tokens or subgraphs in `temporal.db`). When `TEMPORAL_ADDRESS` is unset, existing synchronous `SimulatedEffectRunner` (`cluster_mutations: 0` on Presets A–C) runs unchanged.
    *   Workflow code in `../../src/workflows/` imports `@temporalio/workflow`, zero-import `../../src/contracts/literals.ts`, and `import type` Activity interfaces only, bundled into `../../dist/workflow-bundle.js`.
    *   `rejectSignal` sets phase `REJECTED_BY_HUMAN` and does not touch `.tf`. A `24h` timeout with no signal sets `HANDOFF_FAILED`. Both phases already exist on `INCIDENT_PHASES` (`schemas.ts` lines 49 and 55). `approveSignal` runs: (1) re-check snapshot, Red Button generation, and Gate 1 (`RECHECK_RED_BUTTON_AND_SNAPSHOT`); (2) idempotent `hcledit attribute set` (`REMEDIATION_APPLYING`); (3) canary via `read_otlp_metrics_gauge` or `read_otlp_metrics_sum`, pass only when `post_apply <= threshold` (`CANARY_VERIFYING`); (4) `SYMPTOM_VERIFIED_CLOSED`, or `SAGA_COMPENSATING` then `SAGA_ROLLED_BACK` on canary failure or `redButtonSignal`. Activity signatures, signal payloads, and `proxyActivities` timeouts are in Item 11. The `sre-agent-runtime` worker listens only on `sre-remediation`. The ingestion worker listens only on `cartography-sync`.
2.  **Scheduled/Triggered Asset Sync (`cartographySyncWorkflow` on `cartography-sync`):**
    *   Runs inside `ingestion-worker` (`--profile live-connectors`), orchestrating one-shot Cartography module syncs, quiet post-exit Neo4j APOC JSONL export, and Stitcher atomic Parquet generation publishing.

### 9. Console UI: Connected Estate Canvas, Saga Panel & Ingest Health Drawer

1.  **Connected Estate Canvas (`cytoscape` + `cytoscape-dagre`):** Renders the stored causal path with a hop stepper (`1..8`, default `3`), layer/edge filter chips, dimmed off-path nodes, collapsed compound containers, `800 ms` `specialist_handoff` target pulses, a hop-ordered side list, and a **Staged Change Set** banner with live CEL `QUALIFIED` / `QUALIFICATION FAILED` badges. Stepper clicks slice `ops.causal_paths`. They do not re-query DuckPGQ.
2.  **Split-Pane Inspector & Remediation Saga Panel:** Tabs for `Node & Change Set` (live RED metrics + clickable error exemplar `trace_id` chains), `.tf Unified Diff`, `CEL Guard Proof` (`invariant_results` `before -> after` tables), `Remediation Saga` (`workflowId`, shifted trace attributes, `predeclared_undo_command`, **Approve Remediation / Reject** Signal buttons, and live `REMEDIATION_APPLYING` / `CANARY_VERIFYING` / `SAGA_ROLLED_BACK` progress), and **Ingest & Sync Health Drawer** (`snapshots/CURRENT` generation badge, staged event count, and `ingest_quarantine` diagnostics).

## Alternatives Considered

### Alternative A: Three-Database Runtime Split (Querying Neo4j, Prometheus/Tempo, and DuckDB Separately)

*   **Pros**: Avoids exporting Neo4j APOC JSONL or rotated OTLP files into Parquet/DuckDB.
*   **Cons**: Splits the Context Graph across three separate databases (`neo4j-driver`, Prometheus/Tempo HTTP APIs, and DuckDB), forcing custom TypeScript cross-store joins for every Gate 1 check and specialist query while exposing Neo4j Bolt to the `sre-agent-runtime` network.
*   **Reason for Rejection**: Publishing atomic `snapshots/gen_<tag>/*.parquet` generations from isolated Cartography + Neo4j APOC Core and reading OTLP files via build-baked DuckDB `otlp` + `duckpgq` converges all four domains (`orbit.*`, `ops.*`, OTLP, `.tf`) into a single read-only DuckDB 2.0 engine with zero cross-store glue code and zero Bolt/cloud credentials inside `sre-agent-runtime`.

### Alternative B: Custom TypeScript Cloud Connectors

*   **Pros**: Writes SQL rows without a Neo4j container in `--profile live-connectors`.
*   **Cons**: Hand-rolling AWS, GCP, Kubernetes, GitHub, GitLab, CircleCI, Spacelift, and PagerDuty connectors duplicates 35+ maintained Cartography modules.
*   **Reason for Rejection**: Apache-2.0 CNCF Cartography (`0.144.0`) already ships those modules, `intel.ontology`, and `MatchLinks`.

### Alternative C: Commercial CloudQuery Hub Plugins

*   **Pros**: Maintained source plugins with a SQL projection.
*   **Cons**: CloudQuery moved source plugins behind commercial hub licensing.
*   **Reason for Rejection**: Cartography stays Apache-2.0 and runs only on the isolated ingestion network.

### Alternative D: DuckLake Multi-Writer Catalog

*   **Pros**: A table format with snapshot semantics inside DuckDB.
*   **Cons**: `duckdb/ducklake` needs a separate PostgreSQL catalog and hit snapshot primary-key races under concurrent writers ([duckdb/ducklake#1283](https://github.com/duckdb/ducklake/issues/1283), [duckdb/ducklake#1870](https://github.com/duckdb/ducklake/issues/1870)).
*   **Reason for Rejection**: One publisher lease plus POSIX `fsync` + `rename` avoids a second catalog. `duckpgq` `1.0.0` and `otlp` `0.8.0` are baked into `/home/node/.duckdb/extensions` at image build (`autoinstall_known_extensions = false`), so the runtime does not download extensions.

### Alternative E: Custom Tree-sitter HCL Byte-Slicer, `@cdktf/hcl2json`, or Whole-File JSON-to-HCL Re-Serialization

*   **Pros**: Avoids bundling a static CLI binary in `../../Dockerfile`.
*   **Cons**: `@cdktf/hcl2json` strips comments and byte offsets; pairing `hcl2json` with a custom `web-tree-sitter` byte-slicer creates two HCL parsers that diverge on interpolations and heredocs; and JSON-to-HCL re-serialization destroys `#`, `//`, and `/* */` engineer comments.
*   **Reason for Rejection**: Tarball-SHA256-verified `minamijoyo/hcledit` (`v0.2.19`, MIT) wraps official HashiCorp `hcl/v2/hclwrite` (`block list`, `attribute get/set`, `fmt`) to read and modify `.tf` attributes with comments preserved and zero custom HCL parser code.

### Alternative F: In-Process `graphology` Heap Copies + `allSimplePaths`, `bytes@3.1.2`, `@pinojs/redact@0.4.0`, or `jsonata`

*   **Pros**: Pure npm packages with small API surfaces.
*   **Cons**: `graphology` pins a full Node-heap graph copy per waiting 24h Saga and `allSimplePaths` stalls worker heartbeats exponentially; `bytes.parse("4Gi")` falls through to `parseInt` and silently returns `4` bytes; `@pinojs/redact` `*` matches depth 2 only and ignores secrets inside free-text strings; and Turing-complete `jsonata` introduces `$eval` and recursion DoS vectors.
*   **Reason for Rejection**: Disk-backed Parquet generations + DuckDB `duckpgq` (`memory_limit = '256MB'`), OTel Collector `redactionprocessor`, strict `apimachinery` `ParseQuantity`, and non-Turing-complete `@marcbachmann/cel-js` (`8.0.0`) eliminate all four failure modes.

### Alternative G: Duplicate Stages 1–5 Inside Temporal Workflows or Use `@dbos-inc/dbos-sdk` as Zero-Infra Default

*   **Pros**: Single orchestration framework from Stage 1 through Saga completion.
*   **Cons**: Running Stages 1–5 inside both `SpecHost` and Temporal creates two `incident_phase` writers, breaks server-less `../../tests/e2e-presets.test.ts`, and risks leaking `DEMO_BEARER_TOKEN` and subgraphs into `temporal.db` history; `@dbos-inc/dbos-sdk` (`5.5.0`) depends on PostgreSQL (`pg@^8.11.3`), breaking zero-DB `node:sqlite` unit tests.
*   **Reason for Rejection**: Keeping Stages 1–5 in `SpecHost` and handing off to `remediationSagaWorkflow` at `AWAITING_HUMAN` (when `TEMPORAL_ADDRESS` is set) preserves instant zero-Docker tests while making post-approval waits, drift re-checks, canary verification, and Saga rollbacks crash-recoverable.

### Alternative H: Third `kind: IntegrationPack` YAML + YAML Agent DSL, `switch (presetId)`, or Fail-Open `readOnlyHint !== false` MCP

*   **Pros**: Fewer TypeScript files when declaring simple prompt-only specialists.
*   **Cons**: A third `IntegrationPack` YAML kind duplicated `ScenarioPack`/`Policy` fields and failed 3-tier (`_small`/`_eu`/`_frontier`) subagent registration; `switch (presetId)` hardcodes service logic in TypeScript; and `annotations.readOnlyHint !== false` evaluates `undefined !== false` as `true`, admitting unannotated mutating MCP tools.
*   **Reason for Rejection**: Strictly two non-overlapping YAML kinds (`ScenarioPack` + `Policy`), one `PackedExports` specialist contract (`defineDomainSpecialist`), and a fail-closed host allowlist (`../../config/mcp-allowlist.json`) keep ownership unambiguous and secure.

## Non-Functional Requirements

*   **Security & Credential Isolation:**
    *   `assertZeroClusterCredentials` stays active on `sre-agent-runtime`; cloud/K8s/SCM tokens and `neo4j:5.26.33` live exclusively on the isolated `ingestion` Compose network (`--profile live-connectors`).
    *   `../../src/control-plane/pathGuard.ts` restricts writes to real files matching `infra/*.tf` (rejecting `..`, symlinks, `.tfstate`, and `.orbit/graph.duckdb`); `/usr/local/bin/hcledit` runs via `execFile` with `shell: false` and scalar-literal validation.
    *   `DEMO_BEARER_TOKEN` and MCP server credentials live in `scopedEnv` / explicit child env lists only—never in thread `arguments`, LLM prompt interpolation, or `temporal.db` workflow history.
*   **Quota, Latency & Storage Bounds:**
    *   Vertex calls across all built-in and plugged-in specialists obey `<= 45 QPM` and `<= 160,000 TPM` per region (`us-central1`, `europe-west4`), `<= 2` concurrent 3-mode sessions, second-`429` `recorded_vertex_replay` fallback, `14` calls / `55,000` tokens per run (`COST_CEILING_BREACHED`), and `<= 500 ms` Red Button (`kill_switch`) abort.
    *   `DuckDBSnapshotGraphRepository` enforces `memory_limit = '256MB'`, `threads = 2`, `<= 60` nodes / `<= 8 KB` tool envelopes, and retains at most `5` unpinned Parquet generations (`<= 500 MB` disk watermark); `ingest_dedup` (`<= 5,000` rows + TTL) and `ingest_quarantine` (`<= 1,000` rows) are bounded outside `kill_switch` SQLite transactions.
*   **Backward Compatibility:**
    *   All five existing test suites (`../../tests/context-graph.test.ts`, `../../tests/control-plane-stages.test.ts`, `../../tests/mistral-wire-normalizer.test.ts`, `../../tests/ring1-isolation.test.ts`, `../../tests/e2e-presets.test.ts`) pass at the end of every phase without Docker and without a Temporal server when `TEMPORAL_ADDRESS` is unset. Phases 1–4 are that two-container baseline. Phases 5–6 add Compose `temporal` and profiled connectors. `.tf` writes persist on Compose and VM disks. Cloud Run's container disk is ephemeral, so live `.tf` apply is a Compose/VM path.

## Risks & Mitigations

| Risk | Mitigation |
| :--- | :--- |
| Dangling edges or container hubs blow up `{1,8}` walks. | Stitcher inserts `placeholderExternalNode`, asserts zero dangling edges, keeps hubs in `ops.graph_nodes`, and drops container kinds and degree `> 50` vertices only as intermediate relays. Readers slice `ops.causal_paths`. |
| Neo4j `uid 7474` volume ownership or torn `apoc.export.json.all` corrupts snapshots. | Export runs only after `cartography` exits with zero active Neo4j write txns; `ingestion-worker` (`uid 1000`) mounts `/var/lib/neo4j/import` read-only and publishes to `./data/snapshots/` via same-FS temp dir + `fsync` + `rename` + `snapshots/CURRENT`. |
| `hcledit` or canvas `.tf` apply bypasses Stage 5, Red Button, or corrupts an in-flight run. | `patch_terraform_resource` is in `FOREVER_HUMAN_ACTION_CLASSES`. `apply-patch` requires Bearer auth, Red Button `ARMED`, Gate 1 `GATE_PASSED`, `expected_snapshot_hash`, and no run in `ACTIVE_APPLY_PHASES` (includes `AWAITING_HUMAN`, excludes `SAGA_ROLLED_BACK` and `SYMPTOM_VERIFIED_CLOSED`). Saga undo `rename`s the `fsync`ed pre-image. |
| Temporal V8 workflow bundle or Ring 1 plug-in imports forbidden Node/native modules. | Purity tests scan `../../src/agent-pkg/`, `../../agents/packed/*`, and `../../src/workflows/` (plus `bundleWorkflowCode` verification), blocking native/Node/control-plane imports at CI time. |

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Implementation Phases

Each phase lands independently with package-root `npm run typecheck && npm test` passing at the end of the phase. Phases 1–4 are the two-container baseline and leave `"build"` as `npm run typecheck && npm run build:web`. Phase 5 adds `"build:workflows"`. `scripts/build-workflows.mjs` does not exist at `bf9f24f`.

1.  **Phase 1 — Dependencies, Zero-Import Literals & Shared Contracts (Items 1–3):** Install npm packages, create `../../src/contracts/literals.ts`, and extend `../../src/contracts/schemas.ts`, `../../src/contracts/ports.ts`, and `../../src/contracts/index.ts`. Do **not** append `tests/declarative-canvas-and-saga.test.ts` to `../../package.json` `scripts.test` until Phase 6.
2.  **Phase 2 — Ring 3 Control Plane, `hcledit` Patcher, Webhook Cleanser, CEL Gate 1 & Built-In Packs (Items 4–8, 13):** Land `../../src/control-plane/pathGuard.ts`, `../../src/control-plane/scenarioPackLoader.ts`, `../../src/control-plane/hclEditPatcher.ts`, `../../src/control-plane/webhookCleanser.ts`, `../../src/control-plane/correlationEngine.ts`, data-driven `../../src/control-plane/gate1Validator.ts`, `../../src/control-plane/controlPlaneFacade.ts`, `../../infra/*.tf`, and `../../scenarios/preset-{a,b,c,d}*.yaml`.
3.  **Phase 3 — DuckDB 2.0 Snapshot Hub & Parquet Stitcher (Item 9):** Land `../../src/graph/parquetStitcher.ts` and `../../src/graph/duckdbSnapshotGraphRepository.ts` (`duckpgq` + `otlp` per-session activation) while leaving `../../src/graph/duckdbQuackGraphRepository.ts` untouched.
4.  **Phase 4 — Composable Standard Agents Tier & MCP Bridge (Items 10, 12a):** Export `defineDomainSpecialist` from `../../src/agent-pkg/agents/sreAgents.ts`, land HTTP graph tools, dynamic specialist loops, `../../agents/packed/standardagent-redis-tf/index.ts`, `../../src/runtime/mcpClientBridge.ts`, `../../config/mcp-allowlist.json`, and `../../src/runtime/loadSpecPackage.ts` / `../../src/runtime/specHost.ts`.
5.  **Phase 5 — Temporal Workflows, HTTP/WS Routes & Console Canvas UI (Items 11, 12b, 14):** Land `../../src/workflows/remediationSagaWorkflow.ts`, `../../src/workflows/cartographySyncWorkflow.ts`, `../../scripts/build-workflows.mjs`, `../../src/runtime/sagaActivities.ts`, `../../src/runtime/ingestionWorker.ts`, `../../src/runtime/httpWsServer.ts` / `../../src/server.ts` routes, and the Cytoscape + Saga + Ingest Health Console (`../../web/index.html`, `../../web/styles.css`, `../../web/app.ts`).
6.  **Phase 6 — Docker/Compose Profiles & Verification Suites (Items 15–16):** Land `../../Dockerfile`, `../../docker-compose.yml`, Neo4j/OTel collector configs, `../../tests/ring1-isolation.test.ts` updates, and `../../tests/declarative-canvas-and-saga.test.ts`, then register the new test file in `../../package.json`.

### Target Files to Create/Modify

#### 1. `../../package.json` & `../../package-lock.json` ([Modify])

*   **Type / Scope**: Package Manifest, Lockfile & Workflow Bundle Script
*   **Proposed Changes**:
    *   In `../../package.json` (Phase 1): add runtime dependencies `yaml` (`^2.9.1`), `@marcbachmann/cel-js` (`^8.0.0`), `diff` (`^9.0.0`), `cloudevents` (`^10.0.0`), `@octokit/webhooks-methods` (`^6.0.0`), `@modelcontextprotocol/sdk` (`^1.32.2`), `@temporalio/client` (`^1.25.0`), `@temporalio/worker` (`^1.25.0`), `@temporalio/workflow` (`^1.25.0`), and `@temporalio/activity` (`^1.25.0`). Add `devDependencies` `@temporalio/testing` (`^1.25.0`), `cytoscape` (`^3.35.0`), and `cytoscape-dagre` (`^4.1.0`) (do not add deprecated `@types/cytoscape`). Leave `"build"` as `npm run typecheck && npm run build:web`. Do not add `"build:workflows"` until Phase 5 (Item 11). Append `tests/declarative-canvas-and-saga.test.ts` to `"test"` in Phase 6 only.
    *   In `../../package-lock.json`: regenerate lockfile resolving `@marcbachmann/cel-js` from `^8.0.0` (`Environment` API) and `@temporalio/*` from `^1.25.0`.
*   **Rationale**: Locks verified permissive open-source packages across Ring 2, Ring 3, V8 workflows, and the `esbuild` browser bundle.

#### 2. `../../src/contracts/literals.ts` ([Create])

*   **Type / Scope**: Zero-Import Shared Literal Constants (V8 Workflow Isolate Safe)
*   **Proposed Changes**:
    *   Export these arrays and nothing else. Zero Node or npm imports.
        *   `REVERSIBLE_ACTION_CLASSES`: `restart_pod`, `scale_out`, `rollback_stateless_deploy`, `toggle_feature_flag`, `drain_node`, `archive_logs` (today `schemas.ts` lines 10–17).
        *   `FOREVER_HUMAN_ACTION_CLASSES`: `modify_stateful_db_config`, `modify_iam_policy`, `delete_storage`, `modify_network_acl`, plus new `patch_terraform_resource` (today lines 19–24 omit the Terraform class).
        *   `INCIDENT_PHASES`: keep every current member (`RECEIVED`, `STAGE_1_DETECTED`, `STAGE_2_INVESTIGATING`, `STAGE_3_PROPOSING`, `STAGE_4_VALIDATING`, `STAGE_5_POLICY_EVAL`, `AWAITING_HUMAN`, `ESCALATED_NO_VALID_FIX`, `BLOCKED_POLICY_DENY`, `REJECTED_BY_HUMAN`, `RECHECK_RED_BUTTON_AND_SNAPSHOT`, `STOPPED_KILL_SWITCH`, `SIMULATED_ACTUATION`, `SYMPTOM_VERIFIED_CLOSED`, `HANDOFF_FAILED`, `COST_CEILING_BREACHED`, lines 40–57) and append `REMEDIATION_APPLYING`, `CANARY_VERIFYING`, `SAGA_COMPENSATING`, `SAGA_ROLLED_BACK`.
        *   `ACTIVE_APPLY_PHASES`: `STAGE_1_DETECTED`, `STAGE_2_INVESTIGATING`, `STAGE_3_PROPOSING`, `STAGE_4_VALIDATING`, `STAGE_5_POLICY_EVAL`, `AWAITING_HUMAN`, `RECHECK_RED_BUTTON_AND_SNAPSHOT`, `SIMULATED_ACTUATION`, `REMEDIATION_APPLYING`, `CANARY_VERIFYING`, `SAGA_COMPENSATING`.
        *   `KNOWN_SPECIALIST_IDS`: `telemetry_k8s`, `change_ast`, `ops_jira_governance`.
        *   `KNOWN_SYMPTOM_METRICS`: `http.server.error_rate`, `http.server.p99_ms`, `db.client.connections.wait_ms`, `pgbouncer.active_clients`, `redis.evicted_keys_per_sec`.
        *   `CANONICAL_ALIAS_KEYS`: `service`, `repo`, `commit_sha`, `trace_id`, `jira_issue`, `k8s_workload`, `tf_address`, `pull_request`.
        *   `CAUSAL_EDGE_KINDS`: seed kinds `DEPENDS_ON`, `DEPLOYED_COMMIT`, `VALIDATED_BY_CI`, `BUILT_FROM_PR`, `TOUCHED_DEFINITION`, `CONSTRAINED_BY_ISSUE`, `HAS_RUNBOOK`, `FIRED_ON`, plus `PROVISIONED_BY_TF` and `CAUSAL_CANDIDATE`.
        *   `TEMPORAL_TASK_QUEUES`: `sre-remediation`, `cartography-sync`.
*   **Rationale**: Gives `../../src/workflows/` and all three rings one shared constant source without pulling `zod` or `node:crypto` into Temporal's V8 isolate bundle.

#### 3. `../../src/contracts/schemas.ts`, `../../src/contracts/ports.ts`, & `../../src/contracts/index.ts` ([Modify])

*   **Type / Scope**: Shared Zod Schemas, Hexagonal Ports & Barrel Exports
*   **Proposed Changes**:
    *   In `../../src/contracts/schemas.ts`: derive action-class and phase enums from `./literals.ts`. Widen `SpecialistIdSchema` to `z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)` and `SymptomMetricSchema` to `z.string().min(1)`. Keep `CandidateProposalSchema.predeclared_undo_command` as `z.string()` (line 94 today). Preset B fixtures pass `''` and `'   '` (`control-plane-stages.test.ts` lines 194 and 456). Put `.min(1)` only on `RemediationSagaInputSchema.undo_spec` and on optional `ActionHintSchema.predeclared_undo_command`. Keep `gate3_canary_status: 'not_run_poc'`.
    *   Field shapes:
        *   `ScenarioPackManifestSchema`: `apiVersion` literal `sre.shipyard.io/v1alpha1`, `kind` literal `ScenarioPack`, `metadata.{id,label,serviceNodeId,policyRefs}`, `spec.killSwitchAfterMs?`, `spec.terraformFiles`, `spec.nodes[]` (seed columns including nullable `file_path` and `aliases[]`), `spec.edges[]`, `spec.codeDefinitions[]` (`fqn`, `file_path`, `fromCommit`, `toCommit`, `fromLiteral`, `toLiteral`), `spec.events[]`, `spec.specialistFindings`. Reject `spec.foreverHuman`, `spec.actionClasses`, `spec.reversibleActionClasses`.
        *   `PolicyManifestSchema`: `kind` literal `Policy`, `metadata.id`, `spec.ingestMappings[]?` (`source`, `eventKind`, CEL map), `spec.correlate.{temporalWindowSeconds,maxGraphHops 1..8,sourceEventKinds,targetEventKinds}`, `spec.gate1?` (`matchActions`, `targetNodeKind?`, `targetNodeIdPrefix?`, `bindings`, `variables[{name,expr}]`, `invariant`, `citation_id`, `passTemplate`, `failTemplate`).
        *   `CloudEventNormalizedDataSchema`: `{ eventKind, aliases[{namespace,value}], edges, attributes }`.
        *   `TerraformPatchPreviewRequestSchema`: `{ file_path, address, pre_image_scalar, post_image_scalar, expected_snapshot_hash }`. `TerraformPatchPreviewResultSchema`: `{ unified_diff, gate1_status, detail }`. `TerraformPatchApplyRequestSchema`: the preview request plus `run_id`.
        *   `TopologyGraphEnvelopeSchema`: `{ generation_id, root_node_id, hop, nodes, edges, truncated }`.
        *   `RemediationSagaInputSchema`: `{ run_id, incident_id, candidate_id, proposal_hash, policy_hash, expected_snapshot_hash, expected_red_button_generation, patch_spec:{file_path,address,post_image_scalar}, pre_image_scalar, undo_spec, canary:{service_name,metric_name,threshold} }`.
        *   `ContextCapsuleSchema`: `{ incident_id, run_id, service_node_id, context_snapshot_hash, causal_spine_subgraph, truncation_meta, correlated_events, domain_tags }`.
    *   In `../../src/contracts/ports.ts`: leave all **8** required `ReadOnlyContextGraphPort` methods (lines 164–185) untouched; add **5** optional methods returning `GraphQueryEnvelope<T>`; add optional `generation_id` on `ContextSnapshotMetadata` (line 157). Extend `ControlPlanePort` (line 221) with optional `previewTerraformPatch`, `applyTerraformPatch`, `listScenarioPresets`, `loadScenarioYaml`, `ingestWebhookEvent`, `listQuarantinedEvents`, `startRemediationSaga`, `signalRemediationSaga`. HTTP bodies use these schemas. `ingestWebhookEvent` returns `{ status: 'staged' | 'duplicate' }` or `{ status: 'quarantine', reason_code }`.
    *   In `../../src/contracts/index.ts`: re-export `./literals.ts`, the new Zod schemas, and the port additions.
*   **Rationale**: Opens specialist, metric, topology, `.tf` patch, webhook, and Saga contracts without breaking existing fixture implementations in `../../tests/control-plane-stages.test.ts` and `../../tests/e2e-presets.test.ts`.

#### 4. `../../src/control-plane/pathGuard.ts` ([Create])

*   **Type / Scope**: Ring 3 Filesystem Allowlist & Symlink Guard
*   **Proposed Changes**:
    *   Export `assertSafeWorkspacePath(filePath: string, demoRoot: string, mode: 'read' | 'write'): string`. Reject `..` segments, `lstat` every path segment from `demoRoot` to reject symlinks, reject paths/realpaths containing `.tfstate` or `.orbit/graph.duckdb`, and reject paths resolving outside `demoRoot`. Allow `read` under `infra/`, `scenarios/`, `policies/`, `agents/packed/`, and `config/mcp-allowlist.json`; allow `write` strictly on existing real files matching `infra/*.tf`.
*   **Rationale**: Enforces filesystem containment for YAML loads and `.tf` writes without overloading `../../src/control-plane/credentialGuard.ts` (which remains unchanged as the boot env scanner).

#### 5. `../../src/control-plane/scenarioPackLoader.ts` ([Create])

*   **Type / Scope**: Ring 3 Multi-Document YAML Loader & CEL Type-Checker
*   **Proposed Changes**:
    *   Parse `---`-separated `ScenarioPack` and `Policy` manifests from `../../scenarios/*.yaml` (and optional `../../policies/*.yaml`) via `parseAllDocuments(yamlText, { lineCounter })` (`yaml` `2.9.1`), returning `{ file, docIndex, line, col, message }` diagnostics.
    *   Validate Gate 1 CEL expressions in strict `new Environment()` and `ingestMappings` CEL expressions in `new Environment({ unlistedVariablesAreDyn: true, homogeneousAggregateLiterals: false, enableOptionalTypes: true })` via `.check()` at load time (`valid === false` rejects the manifest).
    *   Enforce `policyRefs` referential integrity, reject `spec.foreverHuman` / `spec.actionClasses` / `spec.reversibleActionClasses`, validate `terraformFiles` via `pathGuard.ts` (`read`), and compute canonical `manifestBundleDigest`.
*   **Rationale**: Centralizes declarative YAML parsing and compile-time CEL verification in Ring 3.

#### 6. `../../src/control-plane/hclEditPatcher.ts` ([Create])

*   **Type / Scope**: Ring 3 `hcledit` (`hclwrite`) Wrapper, Preview Diff & Atomic Backup Undo
*   **Proposed Changes**:
    *   Resolve `const bin = process.env.HCL_EDIT_BIN ?? '/usr/local/bin/hcledit'`. Release URL: `https://github.com/minamijoyo/hcledit/releases/download/v0.2.19/hcledit_0.2.19_linux_${TARGETARCH}.tar.gz`. Call `execFile(bin, ..., { shell: false })`. When `process.env.NODE_TEST_CONTEXT` is set and `bin` is missing, use a fixture that gets and sets a single `name = <number>` line. Otherwise a missing binary throws. Validate addresses (`^[A-Za-z_][A-Za-z0-9_.]*$`), scalar literals only, no leading `-`, and `pathGuard.ts`.
    *   Implement `indexTerraformDirectory(infraDir)` (`hcledit block list` + `attribute get`, emitting `tf:` nodes, `PROVISIONED_BY_TF` edges, and `tf_desired_replicas` / scalar attributes), `previewAttributePatch` (`hcledit attribute set` on stdin + `createTwoFilesPatch` from `diff` `9.0.0`), `applyAttributePatchToFile` (verify current scalar equals expected `pre_image_scalar` or already equals `post_image_scalar` for idempotent retry, `fsync` sibling backup `.tf.bak.<runId>`, write updated `.tf`), and `restorePreImageBackup` (same-directory `fsync` + `rename` of backup onto target `.tf`).
*   **Rationale**: Uses official HashiCorp `hclwrite` via `hcledit` for comment-preserving `.tf` reads/writes and byte-exact Saga rollback with zero custom HCL parser code.

#### 7. `../../src/control-plane/webhookCleanser.ts` & `../../src/control-plane/correlationEngine.ts` ([Create])

*   **Type / Scope**: Ring 3 Pre-Graph Cleansing, Quarantine & Multi-Hop Correlation
*   **Proposed Changes**:
    *   In `../../src/control-plane/webhookCleanser.ts`: Steps 1–3 as in §5. Step 4 writes the same `./data/runtime_state.sqlite` file as `RuntimeStateStore`, outside `BEGIN IMMEDIATE`. `migrate()` adds `generation_id TEXT` on `runs` when `pragma table_info(runs)` lacks it. DDL:

        ```sql
        CREATE TABLE IF NOT EXISTS ingest_dedup (
          source TEXT NOT NULL,
          delivery_id TEXT NOT NULL,
          received_at TEXT NOT NULL,
          PRIMARY KEY (source, delivery_id)
        );
        CREATE TABLE IF NOT EXISTS ingest_quarantine (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          source TEXT NOT NULL,
          received_at TEXT NOT NULL,
          reason_code TEXT NOT NULL,
          detail TEXT NOT NULL
        );
        ```

        Evict `ingest_dedup` past 24h or 5,000 rows. Evict oldest `ingest_quarantine` past 1,000 rows. Unset secret is `401` before this code runs.
    *   In `../../src/control-plane/correlationEngine.ts`: resolve `(alias.namespace, alias.value)` with deterministic `ORDER BY node_id ASC` tie-breaking and evaluate `Policy.spec.correlate` (`temporalWindowSeconds`, `maxGraphHops <= 8`) to emit `CAUSAL_CANDIDATE` edges (`{ rule_id, matched_alias, time_delta_seconds }`).
*   **Rationale**: Cleanses heterogeneous vendor webhooks before graph entry and links cross-source events deterministically.

#### 8. `../../src/control-plane/gate1Validator.ts`, `../../src/control-plane/controlPlaneFacade.ts`, & `../../src/control-plane/index.ts` ([Modify])

*   **Type / Scope**: Ring 3 Data-Driven CEL Gate 1 & Control Plane Facade
*   **Proposed Changes**:
    *   In `../../src/control-plane/gate1Validator.ts`: keep `export class Gate1Validator` constructable as `new Gate1Validator()` (class at line 162). Optional `{ registry?: ScenarioPackRegistry }` overrides the default load of `scenarios/*.yaml`. Match `spec.gate1` by `matchActions` and target node. Preserve `shaListed`, `hasSchemaMigration`, `UNVERIFIED_ROLLBACK_RISKS`, and `validateSyntaxOnly` (line 312) when no capacity policy matches. `../../src/control-plane/policyEngine.ts` and `credentialGuard.ts` stay unmodified; `patch_terraform_resource` is already covered once it is in `FOREVER_HUMAN_ACTION_CLASSES`.
    *   In `../../src/control-plane/controlPlaneFacade.ts`: wire `ScenarioPackRegistry`, `HclEditPatcher`, `WebhookCleanser`, `CorrelationEngine`, `Gate1Validator`, and dynamic `@temporalio/client` Saga dispatch (when `TEMPORAL_ADDRESS` is set) behind `ControlPlanePort`.
    *   In `../../src/control-plane/index.ts`: re-export `pathGuard`, `scenarioPackLoader`, `hclEditPatcher`, `webhookCleanser`, `correlationEngine`, and updated facade helpers.
*   **Rationale**: Lifts Preset A constants out of TypeScript while keeping byte-for-byte test parity and routing all Ring 3 effects through `ControlPlanePort`.

#### 9. `../../src/graph/parquetStitcher.ts` & `../../src/graph/duckdbSnapshotGraphRepository.ts` ([Create])

*   **Type / Scope**: Atomic Parquet Generation Stitcher & DuckDB 2.0 (`duckpgq` + `otlp`) Hub Reader
*   **Proposed Changes**:
    *   In `../../src/graph/parquetStitcher.ts`: one `snapshots/PUBLISHER.lock`. Map `elementId` to `properties.id`. Keep nullable `file_path`. Insert `placeholderExternalNode`. Assert zero dangling edges. Copy edges into `ops.causal_edges` only when each end is the root, the target, or not a container kind and not degree `> 50`. Materialize `ops.causal_paths` with the lexically smallest shortest `path_node_ids` (hop cap 8). Publish with same-filesystem `fsync` + `rename`. Property graph:

        ```sql
        CREATE OR REPLACE PROPERTY GRAPH ops.causal_graph
          VERTEX TABLES (ops.causal_nodes)
          EDGE TABLES (
            ops.causal_edges
              SOURCE KEY (source_node_id) REFERENCES ops.causal_nodes (node_id)
              DESTINATION KEY (target_node_id) REFERENCES ops.causal_nodes (node_id)
          );
        ```

    *   In `../../src/graph/duckdbSnapshotGraphRepository.ts`: `memory_limit = '256MB'`, `threads = 2`, `autoinstall_known_extensions = false`, `LOAD duckpgq; LOAD otlp;`. Span view uses `CAST(duration AS DOUBLE) / 1000000.0`. Reads of neighborhoods and capsules `SELECT` from `ops.causal_paths`. `../../src/graph/duckdbQuackGraphRepository.ts` stays untouched.
*   **Rationale**: Converges `orbit.*`, Cartography Parquet generations, OTLP telemetry, and `.tf` nodes into one DuckDB 2.0 hub without breaking `:9494` Quack tests.

#### 10. `../../src/agent-pkg/agents/sreAgents.ts` ([Modify]), `../../src/agent-pkg/tools/domainGraphTools.ts` ([Modify]), `../../src/agent-pkg/prompts/specialistPrompts.ts` ([Modify]), `../../src/agent-pkg/handlers/sreHandlers.ts` ([Modify]), `../../src/agent-pkg/hooks/sreHooks.ts` ([Modify]), `../../src/agent-pkg/index.ts` ([Modify]), `../../src/runtime/providers/vertexFetch.ts` ([Modify]), `../../src/runtime/providers/vertexGeminiProvider.ts` ([Modify]), `../../scripts/golden-traces.json` ([Modify]), & `../../agents/packed/standardagent-redis-tf/index.ts` ([Create])

*   **Type / Scope**: Ring 1 Composable Specialist Helper, Graph Tools, Coordinator & Plug-In Proof Package
*   **Proposed Changes**:
    *   In `../../src/agent-pkg/agents/sreAgents.ts`: export `defineDomainSpecialist` next to `specialistAgent()` (line 10) and call that helper for the three tiers. Do not add a second agent factory.
    *   In `../../src/agent-pkg/tools/domainGraphTools.ts` ([Modify]): add `describe_graph_ontology`, `expand_node_neighborhood`, `inspect_linked_code_and_iac`, and `query_trace_attribute_diff_and_exemplar`. `expand_node_neighborhood` slices `ops.causal_paths`.
    *   In `../../src/agent-pkg/prompts/specialistPrompts.ts` ([Modify]): append the three shared tools to `telemetryTools`, `changeTools`, and `opsTools`; append `inspect_linked_code_and_iac` to `changeTools` only.
    *   In `../../src/agent-pkg/handlers/sreHandlers.ts` ([Modify]): replace all four `SPECIALIST_RELATIONSHIPS` loops (`spawnSpecialists` line 107, `recordChildHandoff` line 139, `allSpecialistsSettled` line 176, `collectFindings` line 184) with the loaded `sideA.subagents`. `candidateFromFinding` (line 199) uses `pack_slice` when present and otherwise keeps the Preset A undo and metric strings at lines 216–219.
    *   In `../../src/agent-pkg/hooks/sreHooks.ts` ([Modify]): export the existing hook ids. Do not change execute arities (lines 81, 93, 105).
    *   In `../../src/runtime/providers/vertexFetch.ts` ([Modify]) and `vertexGeminiProvider.ts` ([Modify]): `selectGoldenTrace(traces, modelDefinition, relationship?)`. Both `replayResult` (line 220) and `replayGemini` (line 223) pass `relationship` when the caller has one.
    *   In `../../scripts/golden-traces.json` ([Modify]): optional `relationship` on each trace.
    *   In `../../agents/packed/standardagent-redis-tf/index.ts` ([Create]): import `defineDomainSpecialist` from `sreAgents.ts`. `packageId: 'standardagent-redis-tf'`.
*   **Rationale**: Makes Ring 1 plug-and-play for customer `PackedExports` packages with zero coordinator edits while keeping Ring 1 free of DuckDB, YAML, CEL, and Node fs imports.

#### 11. `../../src/workflows/remediationSagaWorkflow.ts`, `../../src/workflows/cartographySyncWorkflow.ts`, & `../../scripts/build-workflows.mjs` ([Create])

*   **Type / Scope**: Boundary 2 Temporal V8 Workflow Isolates & Bundler Script
*   **Proposed Changes**:
    *   In `../../src/workflows/remediationSagaWorkflow.ts`: `import type` this activity surface and proxy it with `startToCloseTimeout: '30s'`, `scheduleToCloseTimeout: '2m'`, `maximumAttempts: 3` (apply is idempotent when the scalar already equals `post_image_scalar`):

        ```ts
        export interface SagaActivities {
          recheckDrift(input: {
            run_id: string;
            expected_snapshot_hash: string;
            expected_red_button_generation: number;
            proposal_hash: string;
          }): Promise<{ ok: true } | { ok: false; phase: 'STOPPED_KILL_SWITCH' | 'BLOCKED_POLICY_DENY' }>;
          applyHcledit(input: {
            run_id: string;
            file_path: string;
            address: string;
            pre_image_scalar: string;
            post_image_scalar: string;
          }): Promise<{ applied: boolean }>;
          readCanary(input: {
            service_name: string;
            metric_name: string;
            threshold: number;
          }): Promise<{ post_apply: number | null; pass: boolean }>;
          restorePreImage(input: { run_id: string; file_path: string }): Promise<void>;
          appendPhase(input: { run_id: string; phase: string }): Promise<void>;
        }
        ```

        Signals: `approve` payload `{ actor: string; approved_at: string }`, `reject` payload `{ actor: string; reason: string }` (phase `REJECTED_BY_HUMAN`), `red_button` payload `{ red_button_generation: number }`. `condition(..., '24h')` timeout sets `HANDOFF_FAILED`. Canary `pass` is `post_apply != null && post_apply <= threshold`.
    *   In `../../src/workflows/cartographySyncWorkflow.ts`: one-shot Cartography, post-exit APOC export, Stitcher publish. Queue `cartography-sync` only.
    *   In `../../scripts/build-workflows.mjs` and `../../package.json` (Phase 5): add `"build:workflows": "node scripts/build-workflows.mjs"` and append it to `"build"`. `bundleWorkflowCode` writes `../../dist/workflow-bundle.js`.
*   **Rationale**: Guarantees deterministic V8 workflow replay across restarts and deploys.

#### 12a. `../../src/runtime/loadSpecPackage.ts` ([Modify]), `../../src/runtime/cannedSpecialistFindings.ts` ([Modify]), `../../src/runtime/specHost.ts` ([Modify]), `../../src/runtime/mcpClientBridge.ts` ([Create]), & `../../config/mcp-allowlist.json` ([Create])

*   **Type / Scope**: B3 multi-package host and fail-closed MCP client (Phase 4)
*   **Proposed Changes**:
    *   Create `../../src/runtime/mcpClientBridge.ts`. Load `../../config/mcp-allowlist.json` (`servers[].name`, `transport`, `command`, `args`, `env` name list, `tools`). Deny any `mcp:` tool not in `tools`. Copy only named env vars into the child. Cap results at `<= 8 KB`.
    *   In `loadSpecPackage.ts`: add `loadSpecPackages()` over `../../src/agent-pkg` and `../../agents/packed/*`.
    *   In `cannedSpecialistFindings.ts`: keep `PRESET_A_FINDINGS` and `cannedFindingFor(relationship)` when the pack has no finding.
    *   In `specHost.ts`: delete the `this.host.package.tools` fallback in `executeToolCall` (line 678). Dispatch hooks with the `sreHooks.ts` arities. `createSubagent` (line 938) injects the stored causal slice plus `pack_slice`. Pass `relationship` into golden replay. Reuse `MISTRAL_QPM_LIMIT`, `MISTRAL_TPM_LIMIT`, `COST_CEILING_CALLS`, and `COST_CEILING_TOKENS`.
*   **Rationale**: Plug-in loading and tool scope land before Temporal.

#### 12b. `../../src/runtime/sagaActivities.ts` ([Create]), `../../src/runtime/ingestionWorker.ts` ([Create]), `../../src/runtime/httpWsServer.ts` ([Modify]), & `../../src/server.ts` ([Modify])

*   **Type / Scope**: B3 routes and single-queue workers (Phase 5)
*   **Proposed Changes**:
    *   `sagaActivities.ts` implements `SagaActivities` and delegates to `ControlPlanePort`. Its worker `taskQueue` is `sre-remediation` only.
    *   `ingestionWorker.ts` `taskQueue` is `cartography-sync` only. A test fails if one worker registers both queues.
    *   In `httpWsServer.ts`: extend `GRAPH_METHODS` (line 29) with the four new tools, not `get_topology_graph`. `apply-patch` uses `ACTIVE_APPLY_PHASES` from Item 2. Webhook route returns `401` when the vendor secret is unset, `429` above 10 rps, `413` above 256 KB.
    *   In `server.ts`: change `openGraph()` (line 41) to the §2.4 precedence (`CONTEXT_GRAPH_SNAPSHOT_DIR`, then Quack URL, else undefined). Start the `sre-remediation` worker only when `TEMPORAL_ADDRESS` is set.
*   **Rationale**: HTTP and workers stay optional for server-less `npm test`.

#### 13. `../../infra/checkout.tf`, `../../infra/redis.tf`, `../../scenarios/preset-a-pgbouncer.yaml`, `../../scenarios/preset-b-stateful-iam.yaml`, `../../scenarios/preset-c-kill-switch.yaml`, & `../../scenarios/preset-d-terraform-redis.yaml` ([Create])

*   **Type / Scope**: `hcledit fmt`-Normalized Terraform Files & Built-In Declarative YAML Packs
*   **Proposed Changes**:
    *   Create `../../infra/checkout.tf` (`kubernetes_deployment.checkout_service`, `pgbouncer_pool.checkout_db` with `#`, `//`, `/* */` comments) and `../../infra/redis.tf` (`kubernetes_deployment.cart_service`, `google_redis_instance.cart_cache` with `maxmemory_mb = 4096`, `reserved_system_mb = 512`, and comments), pre-formatted with `hcledit fmt`.
    *   Preset A `Policy` `pgbouncer-connection-ceiling` (bindings: `pool_from` at `sha_417` = 40, `pool_to` at `sha_418` = 80, `reserved` = `reserved_other_services`, `ceiling` = `max_client_conn`, `citation_id` from `jira:`):

        ```yaml
        variables:
          - { name: effective_replicas, expr: 'action == "scale_out" ? candidate_replicas : current_replicas' }
          - { name: effective_pool, expr: 'action == "rollback_stateless_deploy" ? pool_from : pool_to' }
          - { name: projected, expr: "effective_replicas * effective_pool + reserved" }
        invariant: "projected <= ceiling"
        passTemplate: "GATE_PASSED: projected_db_connections ${effective_replicas} * ${effective_pool} + ${reserved} = ${projected} <= ${ceiling}"
        failTemplate: "GATE_FAILED: projected_db_connections ${effective_replicas} * ${effective_pool} + ${reserved} = ${projected} > ${ceiling} citing ${citation_id}"
        ```

        That yields `"6 * 80 + 40 = 520 > 200"`, `"1 * 80 + 40 = 120 <= 200"`, `"3 * 40 + 40 = 160 <= 200"`, and `"jira:PLAT-1092"`.
    *   Preset B puts `modify_stateful_db_config` and `modify_iam_policy` only on `specialistFindings[].proposed_candidates[].action_classes`. No `spec.gate1`. No `spec.foreverHuman`.
    *   Preset D `redis-memory-ceiling` uses `buffer_from_mb` 512 at `sha_501`, `buffer_to_mb` 1024 at `sha_502`, `reserved_system_mb` 512, and `effective_ceiling` = `patched_value` on `patch_terraform_resource` else `maxmemory_mb` 4096. Invariant `projected <= effective_ceiling` with `projected = effective_replicas * effective_buffer_mb + reserved_system_mb`. Results: `6 * 1024 + 512 = 6656 > 4096`, `4 * 512 + 512 = 2560 <= 4096`, `4 * 1024 + 512 = 4608 <= 8192`.
*   **Rationale**: Supplies complete declarative fixtures for Preset A/B/C parity and Preset D zero-coordinator-edit verification.

#### 14. `../../web/index.html`, `../../web/styles.css`, & `../../web/app.ts` ([Modify])

*   **Type / Scope**: Operator Console UI, Cytoscape Estate Canvas, Saga Panel & Ingest Health Drawer
*   **Proposed Changes**:
    *   In `../../web/index.html`: **Connected Estate Canvas** toolbar with hop stepper `1..8` (default `3`). Clicks request a slice of the stored path.
    *   In `../../web/styles.css`: add dark-mode surface elevation (`#0b0e13 -> #11161f -> #171e2a`), `font-variant-numeric: tabular-nums`, CEL `QUALIFIED` / `QUALIFICATION FAILED` badges, Guard Card tables, and Saga phase indicators.
    *   In `../../web/app.ts`: render preset buttons dynamically from `GET /api/demo/config` (preserving `setTimeout` Red Button trip using `preset.killSwitchAfterMs` = `120` on Preset C); mount `cytoscape` + `cytoscape-dagre` with `{1,8}`-hop highlighting, `800 ms` `specialist_handoff` pulses, and staged `.tf` preview/apply calls; render Stage 1 `CAUSAL_CANDIDATE` chains, Stage 3 ranked candidates + diffs, Stage 4 `invariant_results` Guard Cards (removing hardcoded boot placeholder text), clickable trace exemplar chips, **Approve Remediation / Reject** Temporal Signal controls, and Ingest Health quarantine/generation badges.
*   **Rationale**: Connects multi-hop lineage, `.tf` Change Sets, CEL proofs, and Temporal Saga controls in one operator view.

#### 15. `../../Dockerfile`, `../../docker-compose.yml` ([Modify]), plus `../../docker/neo4j/Dockerfile`, `../../docker/neo4j/apoc.conf`, & `../../docker/otel/otel-collector-config.yaml` ([Create])

*   **Type / Scope**: Container Build Baking & Profiled CNCF Compose Topology
*   **Proposed Changes**:
    *   In `../../Dockerfile`: build stage `COPY tsconfig.json ./` before `npm run build` (Phase 5 build includes `build:workflows`; Phases 1–4 image builds use `build:web` only). Runtime stage keeps the existing `INSTALL quack; LOAD quack;` and adds `INSTALL duckpgq FROM community; INSTALL otlp FROM community;`. Download `hcledit` from the v0.2.19 release URL in §7 and verify the SHA-256 values there. `COPY --chown=node:node` `./scenarios`, `./infra`, `./agents/packed`, `./config`, and `./dist/workflow-bundle.js`.
    *   In `../../docker/neo4j/Dockerfile` & `../../docker/neo4j/apoc.conf`: from `neo4j:5.26.33`, copy `$NEO4J_HOME/labs/apoc-*-core.jar` to `/plugins/` and bake `/conf/apoc.conf` (`apoc.export.file.enabled=true`, `apoc.import.file.enabled=false`).
    *   In `../../docker/otel/otel-collector-config.yaml`: configure `otlpreceiver` -> `redactionprocessor` -> `transformprocessor` -> `spanmetricsconnector` -> uncompressed JSON `fileexporter` (`rotation.max_megabytes: 49`).
    *   In `../../docker-compose.yml`: default services are `sre-agent-runtime`, `duckdb-context-graph`, and loopback `temporal`. Set `TEMPORAL_ADDRESS=temporal:7233` on `sre-agent-runtime`. Publish `127.0.0.1:7233:7233` and `127.0.0.1:8233:8233`. Do not hard-`depends_on` in a way that blocks `npm test`. `live-connectors` and `grafana-mcp` stay on the `ingestion` network. Each Temporal worker is pinned to one queue.
*   **Rationale**: Bakes extensions and `hcledit` offline at build time while keeping default Compose fast and live connectors network-isolated.

#### 16. `../../tests/ring1-isolation.test.ts` ([Modify]) & `../../tests/declarative-canvas-and-saga.test.ts` ([Create])

*   **Type / Scope**: Five-Boundary Purity Gate & End-to-End Verification Suite
*   **Proposed Changes**:
    *   In `../../tests/ring1-isolation.test.ts`: same forbidden-import scan, plus allow `agents/packed/*` to import `defineDomainSpecialist` from `src/agent-pkg/agents/sreAgents.ts`.
    *   In `../../tests/declarative-canvas-and-saga.test.ts`: assert plain strings `"6 * 80 + 40 = 520 > 200"`, `"1 * 80 + 40 = 120 <= 200"`, `"3 * 40 + 40 = 160 <= 200"`, and `"jira:PLAT-1092"`. Also cover plug-in tool scope, stored `ops.causal_paths` slices (no second `ANY SHORTEST` on stepper clicks), `duration / 1000000.0`, webhook `401` when the secret is unset, `ParseQuantity` (`"4Gi"` -> `4096`), `HCL_EDIT_BIN` fixture under `NODE_TEST_CONTEXT`, `409 RUN_IN_FLIGHT` during `AWAITING_HUMAN`, and `createTimeSkipping()` for reject -> `REJECTED_BY_HUMAN`, timeout -> `HANDOFF_FAILED`, and canary fail -> pre-image `rename`.
*   **Rationale**: Proves every functional, security, parity, and crash-recovery invariant in automated CI.

### Verification Plan

*   **Build & Typecheck** (package root `sre-standard-agent-demo/`): Phases 1–4 run `npm run build` as `tsc -p tsconfig.json --noEmit && node scripts/build-web.mjs`. Phase 5+ also runs `node scripts/build-workflows.mjs`. Node `>=22.18.0`.
*   **Automated Test Suites (`npm test`)**:
    *   `node --test tests/context-graph.test.ts`
    *   `node --test tests/control-plane-stages.test.ts`
    *   `node --test tests/mistral-wire-normalizer.test.ts`
    *   `node --test tests/ring1-isolation.test.ts`
    *   `node --test tests/e2e-presets.test.ts`
    *   `node --test tests/declarative-canvas-and-saga.test.ts` (Phase 6)
*   **Live Browser & Compose Verification**: local Compose serves `http://127.0.0.1:18080/`. The VM IAP tunnel is `http://127.0.0.1:18081/`. Run `docker compose up -d --build` from the package root, trigger **Preset D · Redis TF Drift**, and check the Guard Cards, the stored-path canvas highlight, the Temporal approve signal, and Red Button byte rollback. `.tf` bytes remain on the Compose volume. A Cloud Run disk does not keep them.

--------------------------------------------------------------------------------

*Drafted with EGM*

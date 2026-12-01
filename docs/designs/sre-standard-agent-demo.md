# Governed AI SRE Agent PoC on Standard Agent Specification v0.2.0

*   **Author:** Swaminathan (`swami086`)
*   **Status:** Superseded for Compose topology, the snapshot hub, packed specialists, and the post-Stage-5 saga by [`declarative-context-graph-and-canvas.md`](./declarative-context-graph-and-canvas.md) (2026-11-12). Presets A–C and the five-stage loop below still describe the original PoC.
*   **Date:** 2026-11-11

--------------------------------------------------------------------------------

## Overview

This document specifies a proof-of-concept AI Site Reliability Engineering (SRE) agent and deterministic remediation control plane built to [Standard Agent Specification v0.2.0](https://standardagentspec.org/) (`@standardagents/spec` `0.45.4`, MIT) and deployed onto existing GCP infrastructure in project `propane-galaxy-498403-n8`. All deliverables reside inside `/Users/swami/Documents/Shipyard/sre-standard-agent-demo/`, leaving all existing files in `/Users/swami/Documents/Shipyard/`, all local host DuckDB instances (`~/.orbit/graph.duckdb`), and all running GKE workloads (`sourcegraph`, `openmemory`, `stackgen-web`) untouched, while making zero calls to production Shipyard pull-request environments or Aiden Open Policy Agent (OPA) runners.

To isolate the demo's context graph from any host DuckDB / Torbit file while adding **$0.00 in new GCP compute cost**, one Cloud Run service in `us-west1` runs two containers in one pod. Container A is the Node.js runtime and WebUI (`:8080`). Container B is `duckdb-context-graph` (`duckdb/duckdb:2.0.0`, Quack on `127.0.0.1:9494`, `-readonly`). The baked database file lives in the image at `/data/context_graph.duckdb` (no PVC). Cloud Run uses `--min-instances=0 --max-instances=1 --no-cpu-throttling --cpu-boost` and the service account identity (`roles/aiplatform.user`, `roles/datastore.user`) for Vertex and Firestore. Local `docker compose up` mirrors the same two containers. **Shipyard** (this monorepo's pull-request preview product) and **Aiden** (its Open Policy Agent runner) are never called. **Torbit** (`user-torbit`) indexes TypeScript only, into `sre-standard-agent-demo/.cache/torbit-code.duckdb`, never into `~/.orbit/graph.duckdb`. **EGM** is the Elephant-Goldfish review workflow that produced this design. **Level 0–4** is the Google SRE automation scale: this PoC ships Level 2 (human approval before actuation) and a bounded Level 3 (`allow` only for `rollback_stateless_deploy` and `toggle_feature_flag`). Levels 0, 1, and 4 are out of scope.

The demo serves a technical CTO evaluating how autonomous operations should be governed in production. Starting from an inbound alert webhook (`POST /api/webhooks/incidents`) or a one-click browser scenario launcher, the system runs a five-stage automated remediation loop — **Detection, Scoped Investigation, Proposing a Fix, Validating the Candidate Change, and Enforcing Policy Before Execution** — over the containerized dual-schema DuckDB 2.0 context graph (`orbit` two-commit code AST + `ops` OpenTelemetry, Jira, CI pipeline, and GitHub/GitLab property graph). A live browser WebUI streams real-time Standard Agent thread frames, subagent handoffs, validation diffs, policy verdicts, and itemized Google Cloud Vertex AI inference telemetry across three execution modes: **Full Small (`mistral-small-2503`)**, **Hybrid Tiered (`mistral-small-2503` specialists + `gemini-3.1-pro-preview` synthesis)**, and **Full Frontier (`gemini-3.1-pro-preview`)**.

## The Problem

Enterprise engineering leaders evaluating AI SRE tools face four recurring failures in current agent prototypes:

1.  **Monolithic prompts collapse under multi-platform context.** During a real outage, root cause spans OpenTelemetry traces and logs, recent GitHub/GitLab pull requests, CI pipeline environment flags, source-code configuration constants, and Jira operational constraints. Stuffing raw telemetry and diffs from every tool into one agent's context window overflows small-model attention, inflates token bills quadratically across turns, and grants a single prompt read/write reach across unrelated systems.
2.  **Reasoning, technical validation, and policy permission are conflated.** Many agent demos either hand `kubectl` or infrastructure credentials directly to a language model or put a single policy-as-code check in front of execution. A deterministic policy check only proves an action class (such as `scale_out`) is permitted to run; it cannot detect that scaling a service from 3 to 6 replicas will breach an upstream `PgBouncer` connection ceiling (`max_client_conn = 200`) and worsen the outage. Conversely, a stateful database or IAM change can pass a syntax dry-run cleanly while carrying an unacceptable blast radius that requires permanent human gating.
3.  **Vendor-locked agent code blocks model portability and cost control.** Multi-agent investigation multiplies model calls by 10x to 15x compared to single-turn chat. Routing high-frequency, bounded telemetry and AST lookups through a frontier model ($2.00 uncached input / $0.20 cached input / $12.00 output per million tokens, plus hidden thinking tokens) creates unsustainable annual API spend at fleet alert volumes (e.g., 2,000 alerts/day), whereas untuned small models ($0.10 input / $0.30 output per million tokens) can drift if forced to drive complex multi-stage orchestration loops in prompts.
4.  **Canned AI SRE demos hide failure modes from skeptical CTOs.** Demos that print a green checkmark without showing competing specialist hypotheses, raw token and reasoning-token bills, tool-call error counters, or a durable kill switch fail scrutiny from platform leaders who have operated production incident pipelines.

**Proposed Solution:** Decouple the agent package, runtime host, and deterministic SRE control plane using Standard Agent Specification v0.2.0:

*   **Structured Dual-Schema Context Graph in a Dedicated Containerized DuckDB 2.0 Instance:** Never touch the developer's existing local DuckDB / Torbit instance (`~/.orbit/graph.duckdb`). Run a dedicated `duckdb/duckdb:2.0.0` Docker container (`-readonly -serve` exposing DuckDB 2.0's authenticated Quack HTTP server on `:9494`) hosting `orbit.*` tables (`_orbit_manifest`, `gl_file`, `gl_definition`, `gl_edge` across healthy commit `sha_417` [`MAX_POOL_SIZE = 40`] and regressed commit `sha_418` [`MAX_POOL_SIZE = 80`]) alongside operational entities and directed relationships in `ops.*` tables (`otel_traces`, `otel_logs`, `otel_metrics`, `graph_nodes`, `graph_edges`, `ci_pipeline_logs`).
*   **Deterministic `HandlerSide` Orchestration + Scoped Specialists:** Own the 5-stage state machine in deterministic TypeScript (`defineHandler`), delegating Stage 2 investigation concurrently to three bounded, read-only `PromptSide` specialists (`telemetry_k8s`, `change_ast`, `ops_jira_governance`), ranking competing proposals in Stage 3 via `ThreadState.decide()`, validating all candidates deterministically in Stage 4 (Gate 1 syntax + graph blast-radius check), and gating simulated execution in Stage 5 behind a pure policy-as-code engine and a durable Red-Button kill switch (Firestore Native mode in GCP / SQLite locally).
*   **Live Three-Mode Vertex AI Cost & Reliability Comparison:** Execute identical incident webhooks on managed Vertex AI endpoints across Full Small (`mistral-small-2503`), Hybrid Tiered (`mistral-small-2503` + `gemini-3.1-pro-preview`), and Full Frontier (`gemini-3.1-pro-preview`, `location: 'global'`, `thinkingConfig: { thinkingLevel: 'LOW' }`), streaming live itemized tokens, latency, tool-call fidelity, and fleet-annualized USD cost to the CTO WebUI.

## Goals

*   **Spec-Portable Agent Package:** Author all agents, handlers, prompts, tools, models, and hooks strictly against MIT-licensed `@standardagents/spec` (`0.45.4`) and `zod@^4.0.0` with zero private runtime imports inside `agents/`, accompanied by a scoped Node.js v0.2.0 runtime host (`<= 500` LOC, Node `>=22.18.0`) supporting sequential step loops, isolated child subagent threads, `RuntimeStateStore` persistence, `ThreadState.decide()`, and single-use ticket WebSocket streaming (`depth=2&includeSilent=true`).
*   **Isolated Containerized DuckDB 2.0 Context Graph (`<= 50 MB`, Zero Host DB Touch):** Ship a containerized seed & serve pipeline (`duckdb/duckdb:2.0.0`) that builds `context_graph.duckdb` inside Docker—never opening or modifying the existing host `~/.orbit/graph.duckdb` (`DuckDB v1.5.5`)—and serves `orbit.*` (`sha_417` `MAX_POOL_SIZE = 40` vs. `sha_418` `MAX_POOL_SIZE = 80`) + `ops.*` tables read-only over Quack on `127.0.0.1:9494` inside the Cloud Run pod (and the matching local Compose service).
*   **End-to-End Five-Stage Loop Across Three Verifiable Presets:**
    *   *Preset A (Competing Proposals & Stage 4 Blast-Radius Rejection):* `telemetry_k8s` proposes `scale_out` (`3 -> 6` replicas) and `change_ast` proposes `rollback_stateless_deploy` (`sha_418 -> sha_417`, reverting PR `#418` which raised `MAX_POOL_SIZE` from `40` to `80` while CI passed with `MOCK_DB=true`); Stage 4 deterministically rejects `scale_out` against `PgBouncer` `max_client_conn = 200` (`6 * 80 + 40 reserved = 520 > 200`) and passes `rollback_stateless_deploy` (`3 * 40 + 40 reserved = 160 <= 200`) into Stage 5 policy (`require_human` under Level 2 default pack, or bounded `allow` when the Level 3 reversible-rollback policy pack is selected in the UI).
    *   *Preset B (Passes Stage 4 Syntax Check, Blocked at Stage 5 Policy):* Candidate fix modifies stateful `PgBouncer` pool configuration and widens a Cloud SQL IAM binding; Stage 4 syntax dry-run passes, and Stage 5 deterministically enforces `require_human` (`forever_human` class, zero Level 3 promotion path).
    *   *Preset C (Durable Red-Button Kill Switch & Zero TOCTOU Bypass):* Activating the Red Button during Stage 2 investigation or while parked at Stage 5 `require_human` aborts active Vertex HTTP streams within `<= 500 ms`, terminates child subagent threads, increments persistent `red_button_generation` (backed by Firestore Native mode on GCP Cloud Run and SQLite locally so state survives Cloud Run scale-to-zero and container recycles), blocks actuation if an operator clicks Approve afterward (`KILL_SWITCH_TRIPPED`), and preserves `STOPPED` + `cluster_mutations: 0` across container restarts.
*   **Live Vertex AI Three-Mode Cost & Quality Telemetry:** Measure and stream exact per-call and cumulative metrics (`uncached_input_tokens`, `cached_input_tokens`, `visible_output_tokens`, `reasoning_tokens`, `ttft_ms`, `total_llm_ms`, `graph_query_ms`, `malformed_tool_calls`, `step_cap_hits`, `cost_usd`, and annualized cost at configurable daily alert volume) across `mistral-small-2503`, Hybrid Tiered, and `gemini-3.1-pro-preview` in `propane-galaxy-498403-n8`, backed by a static region shard (Full Small specialists on `us-central1`, Hybrid specialists on `europe-west4`), an in-process `<= 45 QPM` bucket per region, and a badged recorded-replay fallback if a region still returns `429` against the `60 QPM` ceiling.
*   **Zero-Idle-Cost GCP Deployment & One-Command Local Execution:** Boot locally via `docker compose up` and deploy one Cloud Run service in `us-west1` (`--min-instances=0 --max-instances=1 --no-cpu-throttling --cpu-boost`) with per-container limits: Container A `cpu: 1`, `memory: 1Gi`; Container B `cpu: 1`, `memory: 1Gi`. Images push to the existing Artifact Registry `us-west1-docker.pkg.dev/propane-galaxy-498403-n8/stackgen-web/`.

## Non-Goals

*   **No Touching Existing DuckDB Instances or Existing GKE Workloads:** The existing host Torbit DuckDB (`~/.orbit/graph.duckdb`) and existing GKE namespaces (`default`, `sourcegraph`, `openmemory`, `openmemory-smoke`) are strictly read-untouched and unmodified; `user-torbit` indexes TypeScript only, and every call passes `db: sre-standard-agent-demo/.cache/torbit-code.duckdb`. It is never pointed at `context_graph.duckdb` or at `~/.orbit/graph.duckdb`.
*   **No Live Cluster or Cloud Infrastructure Mutations by the Agent:** The agent runtime mounts zero `KUBECONFIG`, Terraform state credentials, or cloud write IAM bindings. Every Stage 5 actuation executes in simulation (`credential_realm: simulated_zero_cluster_creds`, `cluster_mutations: 0`) and records the exact command and pre-declared `undo` inverse it would dispatch.
*   **No Separate ClickHouse Server, No New GKE Workload, No GPU Endpoints:** The PoC does not deploy `clickhouse-server`, does not create a namespace or `StatefulSet` on GKE `stackgen-web`, and does not deploy `vLLM`. A commented ClickHouse DDL sketch lives in `README.md` only. Existing GKE namespaces stay untouched.
*   **No Model Fine-Tuning or Continual Pre-Training Jobs:** `mistral-small-2503` runs untuned via Vertex serverless `:streamRawPredict` and is explicitly labeled `untuned-managed baseline` in UI and audit outputs.
*   **No Live Gate 2 (Ephemeral Shipyard Sandbox) or Gate 3 (Canary Rollout) Provisioning:** Stage 4 implements Gate 1 (syntax dry-run + context-graph blast-radius validation) and explicitly stamps `gate2_ephemeral_status: 'not_run_poc'` and `gate3_canary_status: 'not_run_poc'`.
*   **No Anthropic Claude Vertex Integration or Optional Spec v0.2.0 Surfaces:** Anthropic partner models, `ThreadState.runCode` QuickJS/WASM code sandboxing, cross-thread binary attachment copying, and multi-user RBAC are excluded.
*   **No Edits Outside `sre-standard-agent-demo/`:** Existing files, git hooks, and Python evaluation scripts in `/Users/swami/Documents/Shipyard/` remain untouched.

## Open Questions

*   *None open from brainstorming.* Pre-implementation deployment requires verifying one-time Vertex Model Garden card enablement for `mistral-small-2503` in `propane-galaxy-498403-n8` (`us-central1` and `europe-west4`), enforced automatically by a preflight `npm run doctor:vertex` script specified in the Technical Plan.

## Critical User Journeys (CUJs)

### CUJ 1: Webhook-Driven Competing Proposal Resolution & Three-Mode Cost Comparison (Preset A)

*   **Given**: The `sre-agent-runtime` Cloud Run service and the dedicated `duckdb-context-graph` Docker container (`duckdb/duckdb:2.0.0` `-readonly -serve` on `:9494`) are reachable, Red Button is `ARMED` (`generation = 0`), Policy Pack `v1-level2-default` is active, and the CTO is viewing the WebUI in Three-Mode Comparison view (`Full Small`, `Hybrid Tiered`, `Full Frontier`).
*   **When**: The CTO clicks **Trigger Preset A Webhook** (or runs the displayed `curl -X POST /api/webhooks/incidents` command) for the `checkout-service` HTTP 5xx (18.4%) and p99 latency (`4,200 ms`) alert.
*   **Then**:
    1.  The intake endpoint creates three isolated `run_id` / root `threadId` trees, connects the browser WebSocket (`depth=2&includeSilent=true`) hydrated from the runtime journal, and begins Stage 1 (`DETECTED`).
    2.  In Stage 2 (`INVESTIGATING`), each run's deterministic `HandlerSide` coordinator spawns `telemetry_k8s`, `change_ast`, and `ops_jira_governance` concurrently (`maxSteps: 4`, `parentCommunication: 'implicit'`). `telemetry_k8s` reads `ops.otel_traces`/`ops.otel_logs` (`PgBouncer max_client_conn saturation`) and proposes `scale_out` (`3 -> 6` replicas). `change_ast` traverses `ops.graph_edges` (`deploy-891 -> pipeline-8812 [MOCK_DB=true] -> pr-418`) into `orbit.gl_definition` (`sha_417` `MAX_POOL_SIZE=40` vs. `sha_418` `MAX_POOL_SIZE=80`) and proposes `rollback_stateless_deploy` (`sha_418 -> sha_417`). `ops_jira_governance` retrieves Jira `PLAT-1092` and runbook `RB-DB-04` (`PgBouncer max_client_conn = 200`, `40` connections reserved by sibling services, max `160` available to `checkout-service`).
    3.  In Stage 3 (`PROPOSING`), `ThreadState.decide()` scores and outputs `ranked_candidates[]` containing both `rollback_stateless_deploy` and `scale_out`, streaming `telemetry_llm_call` (`call_kind: 'decide'`) usage. Both models tag `probability_source: 'structured_rubric'` (`logprobs_available: false`). Gemini also round-trips `part.thoughtSignature` on multi-step tool calls.
    4.  In Stage 4 (`VALIDATING` — Gate 1), the deterministic validator tests both candidates against the `duckdb-context-graph` container: `scale_out(6)` on `sha_418` fails (`GATE_FAILED: projected_db_connections 6 * 80 + 40 = 520 > pgbouncer.max_client_conn 200`), while `rollback_stateless_deploy(sha_417)` passes (`GATE_PASSED: projected_db_connections 3 * 40 + 40 = 160 <= 200`, `gate2: not_run_poc`, `gate3: not_run_poc`).
    5.  In Stage 5 (`POLICY_GATED`), the pure policy engine evaluates `rollback_stateless_deploy` under `v1-level2-default`, returning `require_human` (`rule_id: 'reversible.rollback.level2'`) with pre-declared `undo: rollout undo deployment/checkout-service --to-revision=418` and `cluster_mutations: 0`. The WebUI comparison bar displays side-by-side latency, step counts, uncached/cached/output/reasoning tokens, per-incident USD cost across Small (~$0.004), Hybrid (~$0.025), and Frontier (~$0.12+), and annualized spend at 2,000 alerts/day.

### CUJ 2: Stage 4 Syntax Pass vs. Stage 5 Forever-Human Policy Gate (Preset B)

*   **Given**: Policy pack `v2-level3-reversible` is active (it can `allow` a Gate-1-passing `rollback_stateless_deploy` or `toggle_feature_flag`). Seed nodes for this preset, written by `scripts/seed-context-graph.sql`: `dbproxy:pgbouncer-orders` (`node_kind: DatabaseProxy`, `max_client_conn: 200`) and `iam:cloudsql-orders-admin` (`node_kind: IAMBinding`, `role: roles/cloudsql.admin`), joined by `DEPENDS_ON` from `svc:orders-db`. The alert fixture asks for both a pool-config edit and an IAM widen, so Stage 3 emits one candidate with `action_classes: ['modify_stateful_db_config', 'modify_iam_policy']`.

*   **When**: The CTO triggers **Preset B** (`orders-db` connection saturation where the proposed remediation edits `PgBouncer` stateful pool parameters and widens Cloud SQL IAM role `roles/cloudsql.admin`).
*   **Then**: Stage 4 Gate 1 reports `syntax_valid: true` (`gate2_ephemeral_status: 'not_run_poc'`). Stage 5 returns `decision: require_human`, `rule_id: 'permanent_human.irreversible_or_iam'`, `max_autonomy_level: 2`. The Level 3 pack does not promote this candidate. `cluster_mutations` stays `0`.

### CUJ 3: Live Red-Button Kill Switch & Post-Approval TOCTOU Protection (Preset C)

*   **Given**: Preset A has parked at `AWAITING_HUMAN` in Stage 5 (or is mid-flight in Stage 2 streaming tokens from Vertex AI).
*   **When**: The CTO clicks the **Red-Button Kill Switch** (or `POST /api/webhooks/incidents` with `presetId: 'preset_c'`, which runs Preset A's incident and then the demo harness calls `POST /api/control-plane/red-button` with `action: 'trip'` after the first specialist token). The operator may restart the Cloud Run instance, then click **Approve Remediation**.
*   **Then**: The trip increments `red_button_generation` inside `RuntimeStateStore` (Firestore Native on Cloud Run; `./data/runtime_state.sqlite` locally), sets status `TRIPPED`, aborts Vertex `fetch` via `AbortController`, terminates child threads, and appends `control_red_button`. Threads, messages, and KV for the parked run live in the same store, so a scale-to-zero recycle still returns the approval card (`GET /api/incidents`, `GET /api/control-plane/red-button`). Approve re-reads generation inside `runAtomicActuationCheck()`. A mismatch yields `STOPPED_KILL_SWITCH` / `KILL_SWITCH_TRIPPED` and `cluster_mutations: 0`. A `proposal_hash` that does not match the stored candidate yields `PROPOSAL_HASH_MISMATCH` and does not actuate. Reset is an explicit `action: 'reset'` call.

--------------------------------------------------------------------------------

## Technical Plan (Architecture)

### 1. Three-Ring Module Boundary & GCP Existing-Infra Container Topology

Live inspection of project `propane-galaxy-498403-n8` established the exact GCP infrastructure footprint available without provisioning new clusters or VMs:
*   **Cloud Run (`us-central1` / `us-west1`):** Active (`claude-gateway` already deployed), supports multi-container sidecars, native service-account IAM (`roles/aiplatform.user`) with zero static keys, and `--min-instances=0 --max-instances=1 --no-cpu-throttling --cpu-boost` (`$0.00/month` idle within Cloud Run free tier).
*   **Existing GKE Cluster `stackgen-web` (`us-west1-b`):** 3 running nodes — two `e2-medium` nodes in `default-pool` (`87%` and `98%` CPU requested — full) and one `e2-highmem-4` node in `sourcegraph` pool (`63%` CPU / `37%` RAM requested, leaving **~1.4 vCPU and ~19 GiB RAM free** alongside `standard-rwo` / `premium-rwo` PersistentVolume StorageClasses). Note that `stackgen-web` does **not** have GKE Workload Identity enabled (`workloadIdentityConfig: null`) and its node OAuth scopes exclude `cloud-platform`, so running Vertex AI calls on GKE would require managing static service-account JSON keys, whereas Cloud Run provides keyless IAM natively.

The only GCP placement is one Cloud Run service in `us-west1` (`deploy:cloudrun`). `CONTEXT_GRAPH_QUACK_URL` is `http://127.0.0.1:9494` inside the pod and `http://duckdb-context-graph:9494` under Compose. `~/.orbit/graph.duckdb` is never mounted.

1.  **Cloud Run 2-container pod:** Container B (`duckdb-context-graph`) binds Quack to `127.0.0.1:9494` with a TCP `startupProbe` on `:9494`. Container A (`sre-agent-runtime`, `:8080`) sets `dependsOn: [duckdb-context-graph]`, `roles/aiplatform.user`, and `roles/datastore.user`. Persistent control-plane state (threads, messages, KV, incident events, kill switch) is Firestore Native `(default)`, not the container filesystem.
2.  **Why GKE `stackgen-web` is not a placement:** the `sourcegraph` pool taint is `workload=sourcegraph:NoSchedule`; node OAuth scopes omit `cloud-platform`; Workload Identity is off; a `ClusterIP` in `34.118.224.0/20` is not reachable from Cloud Run without an internal load balancer and Direct VPC egress; an empty PVC mounted on `/data` would hide the image's `/data/context_graph.duckdb`. See Alternative H.

```text
+---------------------------------------------------------------------------------------------------+
|         GCP Cloud Run Service (`propane-galaxy-498403-n8`, keyless `roles/aiplatform.user`)       |
|         --min-instances=0  --max-instances=1  --no-cpu-throttling  --cpu-boost ($0 idle)          |
|                                                                                                   |
|  [Browser CTO WebUI] <==== HTTP Hydrate + WS Ticket Stream (depth=2, includeSilent=true) ====>   |
|           |                                                                                       |
|   POST /api/webhooks/incidents (Preset A | B | C or external curl)                                |
|           |                                                                                       |
|           v                                                                                       |
|  +---------------------------------------------------------------------------------------------+  |
|  | CONTAINER A — RING 2: Scoped Node.js Standard Agent v0.2.0 Runtime Host (`src/runtime/`)    |  |
|  | - Thread Client HTTP/WS API (`/api/runtime/threads`, `/auth/websocket-ticket`, `/stream`)   |  |
|  | - Sequential step loop, isolated child threads, `ThreadState.decide()`, hook snapshots      |  |
|  | - RuntimeStateStore: Firestore Native on GCP; ./data/runtime_state.sqlite locally          |  |
|  | - Vertex AI Providers (`@google/genai` Apache-2.0 for Gemini + Mistral `:streamRawPredict`) |  |
|  +--------------------------------------+------------------------------------------------------+  |
|                                         | executes                                                |
|                                         v                                                         |
|  +---------------------------------------------------------------------------------------------+  |
|  | CONTAINER A — RING 1: Portable Standard Agent Package (`src/agent-pkg/` — @standardagents/  |  |
|  |                       spec 0.45.4 + zod@^4.0.0; serializable `env` config only)             |  |
|  |                                                                                             |  |
|  |  Entry Agents: `sre_loop_small` | `sre_loop_hybrid` | `sre_loop_frontier`                   |  |
|  |    sideA: HandlerSide (`sre_stage_coordinator` — deterministic 5-stage state machine)       |  |
|  |    sideB: HumanSide (`{ human: true }` — parks `awaiting_human` on Stage 5 require_human)   |  |
|  |       |                                                                                     |  |
|  |       +-- Stage 2 concurrent subagents (`parentCommunication: 'implicit'`, `maxSteps: 4`,   |  |
|  |            `sessionStop: { name: 'submit_finding' }` — wakes HandlerSide at 0 LLM tokens):  |  |
|  |            1. `telemetry_k8s`       (read-only OTel traces/logs/metrics + K8s state tools)  |  |
|  |            2. `change_ast`          (read-only PR/CI/Deploy + Orbit two-commit AST tools)   |  |
|  |            3. `ops_jira_governance` (read-only Jira issues + service runbook/SLO tools)     |  |
|  +------------------+---------------------------------------------------+----------------------+  |
|                     | DuckDB 2.0 Quack HTTP (`:9494`, `QUACK_TOKEN`)    | control-plane call      |
|                     v                                                   v                         |
|  +-------------------------------------------+   +---------------------------------------------+  |
|  | CONTAINER B sidecar `127.0.0.1:9494`      |   | CONTAINER A — RING 3: Deterministic SRE     |  |
|  | `duckdb-context-graph` (no PVC, no GKE)   |   | Control Plane (`src/control-plane/`)        |  |
|  | Dedicated `duckdb/duckdb:2.0.0` Container |   | - Stage 4 Gate 1 Syntax + Blast-Radius Eval |  |
|  | - foreground `duckdb -readonly -serve`    |   | - Stage 5 Pure Policy Engine (L2 / L3 packs)|  |
|  | - `disable_ssl = true`, baked `/data` db  |   | - RuntimeStateStore (Firestore / sqlite)    |  |
|  | - `orbit.*` AST (`sha_417` & `sha_418`)   |   | - Simulated Effect Runner (`mutations: 0`)  |  |
|  | - `ops.*` OTel, Jira, CI, GitHub/GitLab   |   +---------------------------------------------+  |
|  | - Existing host `~/.orbit/graph.duckdb`   |                                                    |
|  |   is NEVER touched or mounted             |                                                    |
|  +-------------------------------------------+                                                    |
+---------------------------------------------------------------------------------------------------+
                                         |
                     HTTPS + GCP Cloud Run Keyless ADC OAuth2 Bearer
                                         v
             Google Cloud Vertex AI (`aiplatform.googleapis.com` in `propane-galaxy-498403-n8`)
             - `mistral-small-2503` (Full Small: `us-central1` -> `europe-west4`; Hybrid specialists: `europe-west4` -> `us-central1`)
             - `gemini-3.1-pro-preview` (`location: 'global'`, `@google/genai@^3.1.0`, `thinkingLevel: 'LOW'`)
```

*   **Dependency & Portability Rule:** Files under `src/agent-pkg/` import only `@standardagents/spec` (`0.45.4`), `zod` (`^4.0.0`), and pure data schemas plus HTTP helpers. Trust-boundary URLs and tokens come from `await state.instanceEnv('CONTROL_PLANE_BASE_URL')` and `await state.instanceEnv('QUACK_TOKEN')`. Ring 1 never receives `CONTEXT_GRAPH_QUACK_URL` (never non-portable V8 heap singletons or `_notPackableRuntimeContext`, honoring `0.2.0/distribution/packaging`). Prompts never receive write tools, raw SQL strings, or control-plane actuation handles.

---

### 2. Containerized Dual-Schema DuckDB 2.0 Context Graph (`duckdb-context-graph`)

Both graph layers live in a new `context_graph.duckdb` built by `Dockerfile.duckdb` and served on `:9494`.

`Dockerfile.duckdb` is two-stage. The builder copies the `duckdb` binary out of `duckdb/duckdb:2.0.0` onto `debian:bookworm-slim` (the official image is distroless: no shell, no `quack` extension). It runs `INSTALL quack;` into `/opt/duckdb/extensions`, applies `scripts/seed-context-graph.sql`, and writes `/data/context_graph.duckdb` mode `0444`. The runtime stage copies that binary, the extension directory, and the database. The same `INSTALL quack;` runs at `sre-agent-runtime` image build so the Node client can `ATTACH`.

PID 1 is foreground serve, not a background `CALL quack_serve` plus `-no-stdin` (that returns immediately and the process exits 0). Startup:

`duckdb -readonly -init /etc/duckdb/init.sql /data/context_graph.duckdb -serve`

`/etc/duckdb/init.sql` sets `.serve_command` to listen on `127.0.0.1:9494` inside Cloud Run and on `0.0.0.0:9494` only in Compose, with `disable_ssl = true`, `token` from `QUACK_TOKEN`, `allow_other_hostname = true`, `autoinstall_known_extensions = false`, and `enable_external_access = false`. Do not pass `-no-stdin`.

Ring 2 connects with `@duckdb/node-api` `2.0.0-r.1`: `ATTACH 'quack:...' AS ctx (TOKEN ..., DISABLE_SSL true)`. Ring 1 does not import that package. It calls `POST /api/context-graph/query/:method` on Container A. `~/.orbit/graph.duckdb` is never opened.

#### 2.1 Schema `orbit`: Two-Commit Orbit-Inspired Source & Config AST Layer

Modeled on GitLab Orbit Local's core tables (`_orbit_manifest`, `gl_file`, `gl_definition`, `gl_edge` — omitting unused `gl_directory` and `gl_imported_symbol` tables for PoC leanness) and extended with `repo_slug`, `commit_sha`, and `value_literal` columns so two commits of `acme/checkout-service` coexist cleanly:
*   `sha_417` (`a17f00417...`, healthy release `v2.14.1`): `src/db/pool.ts` defines `export const MAX_POOL_SIZE = 40;` (`3 replicas * 40 + 40 sibling-reserved = 160 <= 200 PgBouncer max_client_conn`).
*   `sha_418` (`b18e00418...`, regressed release `v2.14.2` from PR `#418`): `src/db/pool.ts` defines `export const MAX_POOL_SIZE = 80;` (`3 replicas * 80 + 40 sibling-reserved = 280 > 200`, saturating `PgBouncer` in production after passing CI where `MOCK_DB=true` bypassed `PgBouncer`) alongside `src/handlers/checkout.ts` (`CALLS` edge to `acquireOrderConnection` -> `MAX_POOL_SIZE`).

```sql
CREATE SCHEMA IF NOT EXISTS orbit;

CREATE TABLE orbit._orbit_manifest (
  repo_slug        VARCHAR NOT NULL,        -- e.g. 'acme/checkout-service'
  repo_path        VARCHAR NOT NULL,
  project_id       BIGINT  NOT NULL,
  branch           VARCHAR NOT NULL,
  commit_sha       VARCHAR NOT NULL,
  status           VARCHAR NOT NULL,        -- 'indexed'
  last_indexed_at  TIMESTAMP NOT NULL,
  PRIMARY KEY (repo_slug, commit_sha)
);

CREATE TABLE orbit.gl_file (
  id               BIGINT  NOT NULL,
  project_id       BIGINT  NOT NULL,
  repo_slug        VARCHAR NOT NULL,
  commit_sha       VARCHAR NOT NULL,
  path             VARCHAR NOT NULL,        -- repo-relative, e.g. 'src/db/pool.ts'
  name             VARCHAR NOT NULL,
  extension        VARCHAR NOT NULL,
  language         VARCHAR NOT NULL,
  content_snippet  VARCHAR NOT NULL,        -- bounded source excerpt for query-time resolution
  PRIMARY KEY (repo_slug, commit_sha, path)
);

CREATE TABLE orbit.gl_definition (
  id               BIGINT  NOT NULL,
  project_id       BIGINT  NOT NULL,
  repo_slug        VARCHAR NOT NULL,
  commit_sha       VARCHAR NOT NULL,
  file_path        VARCHAR NOT NULL,
  fqn              VARCHAR NOT NULL,        -- e.g. 'src/db/pool.ts::MAX_POOL_SIZE'
  name             VARCHAR NOT NULL,
  definition_type  VARCHAR NOT NULL,        -- PascalCase: 'Function', 'Variable', 'Class', 'Resource'
  value_literal    VARCHAR,                 -- extracted literal for constants/configs ('40' vs '80')
  start_line       BIGINT  NOT NULL,
  end_line         BIGINT  NOT NULL,
  source_text      VARCHAR NOT NULL,
  PRIMARY KEY (repo_slug, commit_sha, fqn)
);

CREATE TABLE orbit.gl_edge (
  repo_slug         VARCHAR NOT NULL,
  commit_sha        VARCHAR NOT NULL,
  source_id         BIGINT  NOT NULL,
  source_kind       VARCHAR NOT NULL,       -- 'File' | 'Definition'
  source_natural_id VARCHAR NOT NULL,       -- path or fqn
  relationship_kind VARCHAR NOT NULL,       -- 'DEFINES' | 'CALLS'
  target_id         BIGINT  NOT NULL,
  target_kind       VARCHAR NOT NULL,
  target_natural_id VARCHAR NOT NULL
);
```

#### 2.2 Schema `ops`: Operational, Telemetry & SDLC Property Graph Layer

Node kinds match the DDL exactly: `Service`, `K8sWorkload`, `DatabaseProxy`, `Alert`, `PullRequest`, `CIPipeline`, `Deployment`, `JiraIssue`, `Runbook`, `IAMBinding`. Edge kinds match the DDL exactly: `DEPENDS_ON`, `DEPLOYED_COMMIT`, `BUILT_FROM_PR`, `VALIDATED_BY_CI`, `TOUCHED_DEFINITION`, `CONSTRAINED_BY_ISSUE`, `HAS_RUNBOOK`, `FIRED_ON`. `source_system` is `otel`, `kubernetes`, `github`, `gitlab_ci`, or `jira`. OpenTelemetry tables are `otel_traces`, `otel_logs`, `otel_metrics`, plus `ci_pipeline_logs`.

```sql
CREATE SCHEMA IF NOT EXISTS ops;

CREATE TABLE ops.graph_nodes (
  node_id          VARCHAR PRIMARY KEY,     -- e.g. 'svc:checkout-service', 'pr:github:acme/checkout-service#418', 'jira:PLAT-1092'
  node_kind        VARCHAR NOT NULL,        -- 'Service' | 'K8sWorkload' | 'DatabaseProxy' | 'Alert' | 'PullRequest' | 'CIPipeline' | 'Deployment' | 'JiraIssue' | 'Runbook' | 'IAMBinding'
  source_system    VARCHAR NOT NULL,        -- 'otel' | 'kubernetes' | 'github' | 'gitlab_ci' | 'jira'
  title            VARCHAR NOT NULL,
  status           VARCHAR NOT NULL,
  repo_slug        VARCHAR,                 -- nullable natural join key -> orbit._orbit_manifest.repo_slug
  commit_sha       VARCHAR,                 -- nullable natural join key -> orbit._orbit_manifest.commit_sha
  file_path        VARCHAR,                 -- nullable natural join key -> orbit.gl_file.path
  symbol_fqn       VARCHAR,                 -- nullable natural join key -> orbit.gl_definition.fqn
  updated_at       TIMESTAMP NOT NULL,
  attributes_json  JSON NOT NULL            -- typed operational attributes (replicas, max_client_conn, ci_env_flags, slo_burn_rate)
);

CREATE TABLE ops.graph_edges (
  edge_id          VARCHAR PRIMARY KEY,
  source_node_id   VARCHAR NOT NULL,
  edge_kind        VARCHAR NOT NULL,        -- 'DEPENDS_ON' | 'DEPLOYED_COMMIT' | 'BUILT_FROM_PR' | 'VALIDATED_BY_CI' | 'TOUCHED_DEFINITION' | 'CONSTRAINED_BY_ISSUE' | 'HAS_RUNBOOK' | 'FIRED_ON'
  target_node_id   VARCHAR NOT NULL,
  weight           DOUBLE DEFAULT 1.0,
  metadata_json    JSON
);

CREATE TABLE ops.otel_traces (
  timestamp        TIMESTAMP NOT NULL,
  trace_id         VARCHAR NOT NULL,        -- workload evidence trace ID (NEVER reused as agent_trace_id)
  span_id          VARCHAR NOT NULL,
  parent_span_id   VARCHAR,
  service_name     VARCHAR NOT NULL,
  span_name        VARCHAR NOT NULL,
  duration_ms      DOUBLE  NOT NULL,
  status_code      VARCHAR NOT NULL,        -- 'STATUS_CODE_ERROR' | 'STATUS_CODE_OK'
  status_message   VARCHAR,
  http_status_code INTEGER,
  deployment_sha   VARCHAR NOT NULL,
  span_attributes  MAP(VARCHAR, VARCHAR)
);

CREATE TABLE ops.otel_logs (
  timestamp        TIMESTAMP NOT NULL,
  trace_id         VARCHAR,
  service_name     VARCHAR NOT NULL,
  severity_text    VARCHAR NOT NULL,        -- 'ERROR' | 'WARN' | 'INFO'
  body             VARCHAR NOT NULL,
  deployment_sha   VARCHAR NOT NULL,
  log_attributes   MAP(VARCHAR, VARCHAR)
);

CREATE TABLE ops.otel_metrics (
  timestamp        TIMESTAMP NOT NULL,
  service_name     VARCHAR NOT NULL,
  metric_name      VARCHAR NOT NULL,        -- 'http.server.error_rate' | 'http.server.p99_ms' | 'db.client.connections.wait_ms' | 'pgbouncer.active_clients'
  metric_value     DOUBLE  NOT NULL,
  unit             VARCHAR NOT NULL,
  labels           MAP(VARCHAR, VARCHAR)
);

CREATE TABLE ops.ci_pipeline_logs (
  pipeline_node_id VARCHAR NOT NULL,        -- 'ci:gitlab:8812'
  job_name         VARCHAR NOT NULL,        -- 'integration-checkout-db'
  step_order       INTEGER NOT NULL,
  env_flags        MAP(VARCHAR, VARCHAR),   -- {'MOCK_DB': 'true', 'POOL_SMOKE_CONCURRENCY': '2'}
  exit_code        INTEGER NOT NULL,
  log_excerpt      VARCHAR NOT NULL
);
```

*   **Cross-Schema Natural Key Integrity & Query Guardrails:** At boot (`/healthz/ready`), the server runs a verification SQL assertion confirming every non-null `(repo_slug, commit_sha, file_path, symbol_fqn)` on `ops.graph_nodes` resolves in `orbit.gl_definition` / `orbit.gl_file`, and computes a SHA-256 `context_snapshot_hash` frozen onto every Stage 4 and Stage 5 audit record. Specialist tools execute parameterized SQL templates only (never LLM-authored SQL), capped at `<= 3` recursive hops (`WITH RECURSIVE ... WHERE depth < 3 AND NOT list_contains(visited, next_id)`), `LIMIT 50` rows, and `<= 8,192` UTF-8 bytes per tool response.

---

### 3. Standard Agent Specification v0.2.0 Mapping

All definitions live in `src/agent-pkg/` and conform strictly to `@standardagents/spec` `0.45.4`:

| Spec Primitive | Name(s) in Package | Backing / Role & Spec Mechanics |
| :--- | :--- | :--- |
| **`defineModel`** | `vertex_mistral_small_us`, `vertex_mistral_small_eu`, `vertex_gemini_pro` | Each `defineModel` `provider` is a `ProviderFactory` from `src/contracts/providers.ts` (not a string). `model` is `mistral-small-2503` or `gemini-3.1-pro-preview`. `fallbacks` names another model (`vertex_mistral_small_us` ↔ `vertex_mistral_small_eu`), never a region string. Prices come from `config/vertex-pricing.json`. `state.decide({ provider })` receives a `DecisionProviderFactory` (`kind: 'decision'`). |
| **`defineAgent` (Root Entry Agents)** | `sre_loop_small`, `sre_loop_hybrid`, `sre_loop_frontier` | `primary: true`, `maxSessionTurns: 20`. `sideA` = `HandlerSide` (`handler: 'sre_stage_coordinator'`, declaring the 3 specialist `SubagentRelationship`s with `parentCommunication: 'implicit'`, `maxInstances: 1`). `sideB` = `HumanSide` (`{ human: true, label: 'On-Call Approver' }`) so Stage 5 `require_human` natively parks the thread in `awaiting_human`. |
| **`defineHandler`** | `sre_stage_coordinator`, `fail_closed_specialist_peer` | `sre_stage_coordinator` drives Stages 1–5. It spawns 3 specialists (`parentCommunication: 'implicit'`). Completion messages cost **0 LLM tokens**. If a child's `status.reason` is `max_side_steps`, the parent stores `HANDOFF_FAILED` and does not advance that finding. `state.decide()` ranks Stage 3. Ring 3 endpoints run Stage 4 and Stage 5. `fail_closed_specialist_peer` is `sideB`: it does not accept a plain-text specialist reply. `sessionStop` runs only after `submit_finding`. |
| **`defineAgent` (Domain Specialists)** | `telemetry_k8s_small` / `_frontier`, `change_ast_small` / `_frontier`, `ops_jira_gov_small` / `_frontier` | `exposeAsTool: true`, `maxSessionTurns: 6`. `sideA` = `PromptSide` (`maxSteps: 4`, `stopOnResponse: false`, `sessionStop: { name: 'submit_finding', messageProperty: 'finding_json' }`). `finding_json` is a `SpecialistFinding` object (same Zod schema the parent reads). `sideB` = `HandlerSide` (`handler: 'fail_closed_specialist_peer'`). On `max_side_steps` the runtime notifies the parent; the peer fails the child closed. |
| **`definePrompt`** | `shared_sre_rules`, `telemetry_k8s_prompt_*`, `change_ast_prompt_*`, `ops_jira_gov_prompt_*` | Every prompt, including `shared_sre_rules`, sets `name`, `toolDescription`, `prompt`, and `model` (`shared_sre_rules` uses `model: 'vertex_mistral_small_us'` as its required model field; includers override per mode). Domain prompts `{ type: 'include', prompt: 'shared_sre_rules' }`. `includePastTools: true`, `parallelToolCalls: false`. |
| **`defineTool` (Scoped Read-Only)** | **Telemetry/K8s:** `query_otel_error_spans`, `query_service_metrics_and_k8s`<br>**Change/AST:** `query_recent_deployments_and_prs`, `query_ci_pipeline_run`, `diff_orbit_symbol_across_commits`<br>**Ops/Jira:** `query_service_constraints_and_jira`, `read_operational_runbook` | Every tool validates arguments with `zod@^4.0.0`, declares `progressArgument: 'intent'` for live UI streaming (`0.2.0/specification/tools` §7), calls `POST /api/context-graph/query/:method` on `await state.instanceEnv('CONTROL_PLANE_BASE_URL')` (instance env, so a caller thread cannot override the URL), and returns structured JSON (`submit_finding` is runtime-injected by `PromptSide.sessionStop`). Zero mutation tools exist in any prompt's `tools` list. |
| **`defineHook`** | `cap_specialist_history` (`filter_messages`), `audit_tool_started` (`tool_call_started`), `audit_tool_done` (`tool_call_done`), `sanitize_untrusted_strings` (`before_store_tool_result`) | `cap_specialist_history` keeps the first `user` message and whole `[assistant(toolCalls), toolResult...]` groups, then drops oldest groups until `<= 12` messages. The two audit hooks are separate `defineHook` ids. `sanitize_untrusted_strings` wraps untrusted log, PR, and Jira text before it is stored. |
| **Human Approval Delivery** | Spec `POST /api/runtime/threads/{threadId}/messages` | Delivers `{ decision: 'approve' \| 'deny', actor, proposalHash }` to `sideB` (`HumanSide`). Stage 5 rejects the message when `proposalHash` ≠ stored `proposal_hash`. No custom `defineThreadEndpoint`. |

---

### 4. Five-Stage Governed Remediation State Machine & Stage 4 vs. Stage 5 Contract

`sre_stage_coordinator` is the sole writer of incident lifecycle transitions. `ThreadState` KV and the incident journal both persist through `RuntimeStateStore` (Firestore Native on Cloud Run, `./data/runtime_state.sqlite` when `RUNTIME_STATE_DRIVER=sqlite`):

```text
RECEIVED --> STAGE_1_DETECTED --> STAGE_2_INVESTIGATING --> STAGE_3_PROPOSING
                                                                   |
     +-------------------------------------------------------------+
     v
STAGE_4_VALIDATING (Gate 1: Syntax + Graph Blast-Radius Check over ranked_candidates[])
     |
     +-- [0 candidates pass Gate 1] -----------------------> ESCALATED_NO_VALID_FIX (closed, mutations=0)
     |
     +-- [First Gate-1-passing candidate selected] --------> STAGE_5_POLICY_EVAL
                                                                   |
            +------------------------------------------------------+-----------------------+
            |                                                      |                       |
     [decision = deny                                  [decision = require_human]   [decision = allow
      OR kill_switch TRIPPED]                                      |                 AND kill_switch ARMED]
            |                                                      v                       |
            v                                               AWAITING_HUMAN (parks sideB)   |
     BLOCKED_POLICY_DENY                                    /             \                |
     (closed, mutations=0)                      [Human Deny]         [Human Approve]       |
                                                     |                     |               |
                                                     v                     +-------+-------+
                                              REJECTED_BY_HUMAN                    |
                                              (closed, mutations=0)                v
                                                                      RECHECK_RED_BUTTON_AND_SNAPSHOT
                                                                          /                 \
                                                               [TRIPPED / Stale]        [Clean]
                                                                      |                    |
                                                                      v                    v
                                                               STOPPED_KILL_SWITCH   SIMULATED_ACTUATION
                                                               (mutations=0)         (dispatched=false,
                                                                                      mutations=0)
                                                                                           |
                                                                                           v
                                                                                   SYMPTOM_VERIFIED_CLOSED
```

#### 4.1 Stage 3 (`PROPOSING`) — `ThreadState.decide()` & Candidate Schema

After the join barrier collects structured `SpecialistFinding` payloads from all three specialists (or halts with `HANDOFF_FAILED` if a required specialist hit `max_side_steps` without calling `submit_finding`), the coordinator builds a deduplicated candidate set (`CandidateProposal[]`). Each candidate carries `action_classes: ActionClass[]` (non-empty; Stage 5 treats the candidate as forever-human if any class is forever-human) and a closed `symptom_metric` (`'http.server.error_rate' | 'http.server.p99_ms' | 'db.client.connections.wait_ms' | 'pgbouncer.active_clients'`). There is no free-form SQL symptom query. Other fields:
*   `candidate_id`, `proposing_specialist`, `action_classes[]` (closed literals: `restart_pod`, `scale_out`, `rollback_stateless_deploy`, `toggle_feature_flag`, `drain_node`, `archive_logs`, `modify_stateful_db_config`, `modify_iam_policy`, `delete_storage`, `modify_network_acl`), `target_node_id`, `parameters`, `cited_node_ids[]`, `cited_commits[]`, `evidence_trace_ids[]`, `predeclared_undo_command`, `symptom_metric`, and `proposal_hash` (SHA-256 of the canonical JSON candidate).
*   The coordinator invokes `await state.decide({ provider, model, context, questions })` (`0.2.0/specification/threads/decisions`) using the mode's synthesis model (`vertex_mistral_small_us` in Full Small; `vertex_gemini_pro` / `gemini-3.1-pro-preview` in Hybrid Tiered and Full Frontier) to score root-cause fit and rank `ranked_candidates[]` **without discarding runner-up proposals**, ensuring Stage 4 visibly tests all proposed fixes.

#### 4.2 Stage 4 (`VALIDATING`) — Deterministic Gate 1 Validator (Separate from Policy)

`Gate1Validator.validateAll(ranked_candidates, contextGraph, snapshotHash)` runs pure TypeScript + read-only DuckDB Quack invariant checks on each candidate in rank order:
1.  **Diff & Target Existence Check:** Confirms target workload/config node and rollback revision (`sha_417`) exist in `ops.graph_nodes` / `orbit._orbit_manifest`, and validates parameter syntax.
2.  **Dependency & Capacity Blast-Radius Simulation:** Traverses `ops.graph_edges` (`DEPENDS_ON` / `CONSTRAINED_BY_ISSUE`) 1–2 hops from `target_node_id`:
    *   For `scale_out(checkout-service, replicas: 6)`: reads deployed `sha_418` `MAX_POOL_SIZE` (`80` from `orbit.gl_definition`) and upstream `dbproxy:pgbouncer-orders` (`max_client_conn = 200`, `reserved_other_services = 40` from `jira:PLAT-1092`). Evaluates projected connections (`6 * 80 + 40 = 520 > 200`), returning **`GATE_FAILED`** (`violated_constraint_id: 'jira:PLAT-1092'`).
    *   For `rollback_stateless_deploy(checkout-service, to_sha: 'sha_417')`: verifies `sha_417` is stateless (`replicas = 3`, `MAX_POOL_SIZE = 40` from `orbit.gl_definition` -> `3 * 40 + 40 = 160 <= 200` `PgBouncer` limit, zero schema migration files between `sha_417` and `sha_418` in `orbit.gl_file`), returning **`GATE_PASSED`** with explicit metadata `{ gate1_status: 'passed', gate2_ephemeral_status: 'not_run_poc', gate3_canary_status: 'not_run_poc', unverified_risks: ['live_traffic_concurrency', 'production_data_skew'] }`.
    *   For Preset B (`modify_stateful_db_config` + `modify_iam_policy`): syntax check passes (`gate1_syntax_status: 'passed'`), forwarding the candidate to Stage 5 specifically to prove policy blocks what syntax validation allows.

#### 4.3 Stage 5 (`POLICY_GATED`) — Pure Policy Engine, Autonomy Packs & Durable Red Button

`PolicyEngine.evaluate(validatedCandidate, policyPack, redButtonState, snapshotHash)` is a deterministic, side-effect-free function:
*   **Kill-Switch Preemption:** If `redButtonState.status === 'TRIPPED'`, returns `decision: 'deny'`, `reason_code: 'KILL_SWITCH_TRIPPED'` regardless of action class or policy pack.
*   **Closed Action-Class Registry:**
    *   *Forever-Human Classes* (`modify_stateful_db_config`, `modify_iam_policy`, `delete_storage`, `modify_network_acl`, and any unrecognized class): hardcoded `max_autonomy_level: 2`. Always returns `decision: 'require_human'`, `rule_id: 'permanent_human.irreversible_or_iam'` under every policy pack (`v1-level2-default` and `v2-level3-reversible`).
    *   *Reversible Stateless Classes* (`rollback_stateless_deploy`, `restart_pod`, `scale_out`, `toggle_feature_flag`, `drain_node`, `archive_logs`): requires non-empty `predeclared_undo_command`. Returns `decision: 'require_human'` under `v1-level2-default` (Level 2 default), and returns `decision: 'allow'` for `rollback_stateless_deploy` / `toggle_feature_flag` when the CTO toggles `v2-level3-reversible` (Level 3 bounded autonomy).
*   **Atomic Actuation & TOCTOU Re-Check:** On human approve (or Level 3 `allow`), `SimulatedEffectRunner.runAtomicActuationCheck()` compares the inbound `proposalHash` to the stored `proposal_hash`, then re-reads `red_button_generation` and `context_snapshot_hash` in one `RuntimeStateStore` transaction. Generation drift aborts as `STOPPED_KILL_SWITCH`. Hash drift aborts as `PROPOSAL_HASH_MISMATCH`. A clean check writes `actuation_simulated` (`dispatched: false`, `cluster_mutations: 0`) and one `symptom_checked` event from `SymptomComparator` (`max_attempts: 1`, `mode: 'fixture'`, metric from `symptom_metric`). There is no compensation-undo path in this PoC.

---

### 5. Google Cloud Vertex AI Providers, Wire Normalization & Cost Accounting

Ring 2 stays MIT-clean: no proprietary `@standardagents/{openai,google}` packages. `src/contracts/providers.ts` exports `ProviderFactoryConfig.fetch` descriptors (`vertex_mistral_small_us`, `vertex_mistral_small_eu`, `vertex_gemini_pro`). `src/runtime/providers/` calls them with Apache-2.0 `@google/genai@^3.1.0` (`vertexai: true`) for `gemini-3.1-pro-preview` and `google-auth-library` + `fetch` for `mistral-small-2503` `:streamRawPredict`:

1.  **Shared Vertex Auth, Rate-Limit & Abort Layer (`vertexFetch.ts`):**
    *   Automatically resolves GCP Application Default Credentials (`gcloud auth application-default login` locally; attached Cloud Run keyless service account in `propane-galaxy-498403-n8`), refreshing OAuth2 tokens automatically before expiry.
    *   Enforces an in-process regional token-bucket limiter (`45 QPM` / `160,000 TPM` per region) with 1 jittered backoff retry on HTTP `429`. If regional Vertex quota remains exhausted during a live CTO presentation, surfaces an explicit UI banner and offers deterministic replay from signed golden fixture traces (`mode: 'recorded_vertex_replay'`).
    *   Links per-thread `AbortController` instances so pressing the Red Button aborts open SSE HTTP streams immediately.
2.  **`VertexMistralProvider` (`mistral-small-2503`):**
    *   **Full Small** uses model name `vertex_mistral_small_us`: primary `us-central1`, Spec `fallbacks` name `vertex_mistral_small_eu`. **Hybrid Tiered specialists** use `vertex_mistral_small_eu`: primary `europe-west4`, fallback `vertex_mistral_small_us`. This splits the six concurrent specialist threads (3 Small + 3 Hybrid) across the two regional `60 QPM` ceilings before any `429`.
    *   Endpoint shape: `https://{location}-aiplatform.googleapis.com/v1/projects/{PROJECT_ID}/locations/{location}/publishers/mistralai/models/mistral-small-2503:streamRawPredict`.
    *   Strips any `@version` suffix from `body.model`, collapses consecutive same-role messages, and maps runtime `toolCallId`s to deterministic 9-char Base62 `[a-zA-Z0-9]{9}` ids (hash of the UUID, not a truncated UUID).
    *   `DecisionProviderInterface.decide()` is the same temperature-`0` JSON rubric used by Gemini (`:rawPredict`), scores in `[0, 1]`, `probability_source: 'structured_rubric'`, `logprobs_available: false`.
3.  **`VertexGeminiProvider` (`gemini-3.1-pro-preview` via `@google/genai@^3.1.0`):**
    *   `new GoogleGenAI({ vertexai: true, project, location: 'global' })`. Model name `vertex_gemini_pro`. Used for Full Frontier turns and for Hybrid Stage 3 `decide()` only.
    *   `config.thinkingConfig = { thinkingLevel: 'LOW' }`. Persist each function-call `part.thoughtSignature` on `ProviderAssistantMessage.reasoningDetails` and send it back on the next tool-result turn. Drop `responseLogprobs` (deprecated on Gemini 3 thinking models).
    *   Read `usageMetadata` (`promptTokenCount`, `cachedContentTokenCount`, `candidatesTokenCount`, `thoughtsTokenCount`). `decide()` uses the same structured JSON rubric as Mistral, not logprobs.
4.  **Unified Multi-Thread Cost & Quality Metering (`telemetryCollector.ts`):**
    *   Dated Vertex list-price catalog (`config/vertex-pricing.json`, dated `2026-11-11`):
        *   `mistral-small-2503`: `$0.10` / 1M input, `$0.30` / 1M output (no cache discount on `:streamRawPredict`; `reasoning: $0.00`).
        *   `gemini-3.1-pro-preview`: `$2.00` / 1M uncached input, `$0.20` / 1M cached input, `$12.00` / 1M output. `thoughtsTokenCount` bills at the output rate.
    *   Every parent step, child specialist step, and `decide()` call emits `telemetry_llm_call` into `RuntimeStateStore` and the WebSocket stream. Roll up Full Small vs Hybrid Tiered vs Full Frontier, plus `malformed_tool_calls`, `out_of_scope_tool_attempts`, `step_cap_hits`, and `daily_alerts * 365 * run_cost_usd`. Abort a mode that exceeds `14` model calls or `55,000` total tokens (`COST_CEILING_BREACHED`).

---

### 6. WebUI Streaming Protocol & CTO Progressive Disclosure

*   **HTTP & WebSocket Endpoints:**
    *   `POST /api/webhooks/incidents`: Body `{ presetId?: 'preset_a' | 'preset_b' | 'preset_c', modes?: ('small' | 'hybrid' | 'frontier')[], policyPack?: 'v1-level2-default' | 'v2-level3-reversible', idempotencyKey: string, alertPayload?: object }`. `preset_c` starts the Preset A incident and the harness trips the red button after the first specialist token. Returns `202` before any model call. Browser and `curl` send `Authorization: Bearer` from `GET /api/demo/config` (demo token only, not a cloud credential).
    *   Spec v0.2.0 Thread Client (`{runtime_prefix} = /api/runtime`), all 13 routes: `POST /auth/websocket-ticket`, `GET /agents`, `POST /threads`, `GET /threads`, `GET /threads/{threadId}`, `PATCH /threads/{threadId}`, `DELETE /threads/{threadId}`, `GET /threads/{threadId}/messages`, `POST /threads/{threadId}/messages`, `DELETE /threads/{threadId}/messages/{messageId}`, `GET /threads/{threadId}/fs/{path}`, `POST /threads/{threadId}/stop`, WebSocket `GET /threads/{threadId}/stream`.
    *   Stream query: `ticket`, `depth=2`, `includeSilent=true`. Frames: `thread_status`, `message_data`, `message_chunk`, and `event`. The 9 event names are `stage_changed`, `specialist_handoff`, `decision_ranked`, `gate1_validated`, `policy_evaluated`, `telemetry_llm_call`, `control_red_button`, `actuation_simulated`, `symptom_checked`. Idle close: 10 minutes.
    *   Demo routes on the same server: `GET /api/demo/config`, `GET /api/incidents`, `GET /api/incidents/:runId/events`, `POST /api/incidents/:runId/events` (runtime telemetry ingest), `GET /api/control-plane/red-button`, `POST /api/control-plane/red-button`, `POST /api/context-graph/query/:method`, `POST /api/control-plane/validate-gate1`, `POST /api/control-plane/evaluate-policy`, `POST /api/control-plane/actuate`, `GET /healthz/ready`.
*   **CTO Dashboard Layout (Single-Screen Progressive Disclosure):**
    1.  **Top Control Bar:** Preset Scenario Launcher (`Preset A: Checkout Pool Exhaustion`, `Preset B: Stateful DB + IAM Block`, `Preset C: Red-Button Mid-Run Abort`), Policy Pack Switch (`Level 2 Human-Gated` vs. `Level 3 Bounded Rollback`), inspectable `curl` Webhook Drawer, and persistent **Red-Button Kill Switch** (`ARMED` green / `TRIPPED` red + generation badge + Reset button).
    2.  **Three-Mode Live Economics & Quality Strip:** Side-by-side live cards for **Full Small (`mistral-small-2503` · `untuned-managed baseline`)**, **Hybrid Tiered (`mistral-small-2503` specialists + `gemini-3.1-pro-preview` synthesis)**, and **Full Frontier (`gemini-3.1-pro-preview` · `thinkingLevel: 'LOW'`)**, showing total USD/incident, annualized spend at `N` alerts/day slider (default `2,000/day`), wall-clock latency, LLM calls, itemized token bar (`uncached in | cached in | visible out | hidden thinking`), and tool-error count.
    3.  **Five-Stage Governed Pipeline Board:** Visual columns for Stages 1–5 annotated with explicit plane badges (**Plane A: Read-Only LLM Reasoning [Zero Cluster Creds]** over Stages 2–3 vs. **Plane B: Deterministic Zero-LLM Control Plane** over Stages 4–5), showing competing specialist cards, Stage 4 `scale_out` `PgBouncer` rejection vs. `rollback_stateless_deploy` pass (`Gate 2/3: not_run_poc`), Stage 5 policy rule receipt + `Approve`/`Deny` action card (`predeclared undo`, `cluster_mutations: 0`), and collapsible drawers for DuckDB `orbit`/`ops` SQL query provenance and raw Standard Agent v0.2.0 WebSocket frames.

--------------------------------------------------------------------------------

## Alternatives Considered

### Alternative A: Separate Open-Source `clickhouse-server` Sidecar + DuckDB Dual-Engine Deployment

*   **Pros**: Runs live ClickHouse HTTP `:8123` queries matching GitLab Orbit Remote's production storage engine natively without SQL dialect translation.
*   **Cons**: On GCP Cloud Run Gen2, container filesystem writes go to an in-memory `tmpfs` billed directly against container RAM; stock `clickhouse-server` consumes ~1.2–2.0 GiB idle RSS and writes background `system.*_log` tables (`trace_log`, `metric_log`, `query_log`, `part_log`) that OOM-kill small instances, adds 8–15s cold-start latency, doubles container memory requirements (`4 GiB` vs. `2 GiB`), risks `:8123` exposure if misconfigured, and forces cross-engine joins (`ClickHouse` <-> `DuckDB`) in TypeScript application memory.
*   **Reason for Rejection**: DuckDB 2.0 supports multiple schemas, `MAP`/`STRUCT`/`JSON` columns, and cycle-safe `WITH RECURSIVE` traversals. The PoC serves one ~25 MB file from the sidecar over Quack. A commented ClickHouse DDL sketch in `README.md` keeps the scale-out reference without a second engine in the demo.

### Alternative B: Deploy Directly on `@standardagents/builder` (`workerd` / Cloudflare Workers Runtime)

*   **Pros**: Uses Standard Agents' first-party runtime and WebSocket client out of the box without writing a custom ~400 LOC step loop.
*   **Cons**: `@standardagents/builder` (`0.45.4`) targets Cloudflare `workerd` V8 isolates and Cloudflare Durable Objects, which cannot run natively on GCP Cloud Run or load native Node C++ addons (`@duckdb/node-api`). Furthermore, package inspection verified that while `@standardagents/spec` (`0.45.4`) is MIT-licensed, `@standardagents/builder`, `@standardagents/openai`, `@standardagents/google`, and `@standardagents/client` carry proprietary FormKit Inc. licenses.
*   **Reason for Rejection**: Authoring definitions against MIT `@standardagents/spec` (`0.45.4`) and executing them on a scoped MIT Node.js v0.2.0 runtime host (`src/runtime/`, `<= 500` LOC) gives a JSON graph proxy on Cloud Run, a Quack client only in Ring 2, and zero proprietary license coupling. `@standardagents/builder` targets `workerd`, which cannot host this pod.

### Alternative C: Drive the Five-Stage Loop via an LLM `PromptSide` Coordinator

*   **Pros**: Eliminates writing deterministic state-transition handler code in `sre_stage_coordinator`.
*   **Cons**: Makes stage ordering (`Investigation -> Proposal -> Gate 1 Validation -> Policy Gate`) depend on probabilistic LLM tool-calling discipline. On an untuned 24B model (`mistral-small-2503`), premature text replies (`stopOnResponse: true`) or skipped tool steps stall the pipeline. Under Spec v0.2.0, `blocking: true` subagents force sequential specialist execution (~3x–4x higher Stage 2 latency), whereas `blocking: false` with default `implicit` parent communication wakes an LLM coordinator separately as each specialist finishes (multiplying coordinator input tokens 3x).
*   **Reason for Rejection**: Spec v0.2.0 `HandlerSide` owns the turn with zero coordinator LLM tokens. Specialists use `parentCommunication: 'implicit'`, `stopOnResponse: false`, and `sessionStop: { name: 'submit_finding' }`. `sideB` is `fail_closed_specialist_peer`, which fails the child if `sideA` returns plain text or hits `max_side_steps` without `submit_finding`. The parent records that child as `HANDOFF_FAILED`.

### Alternative D: Two-Mode Comparison Only (Full Small vs. Full Frontier, Omitting Hybrid Mode)

*   **Pros**: Simpler two-column UI and 33% fewer Vertex API calls when running all modes concurrently.
*   **Cons**: Untuned `mistral-small-2503` excels at narrow, single-domain read-only tool calls (75–80% of incident token volume) but can occasionally drift on final cross-domain conflict synthesis before fine-tuning. If Full Small misses a nuance during a live CTO session without a Hybrid comparator on screen, the viewer concludes small models cannot do SRE work—contradicting Standard Agents' domain-composition principle.
*   **Reason for Rejection**: Including **Hybrid Tiered mode** (`mistral-small-2503` on the 3 Stage 2 specialists + `gemini-3.1-pro-preview` on Stage 3 synthesis/scoring) directly proves Standard Agents' core thesis ("couple each domain prompt to the smallest model that handles its scope"), retains ~80%+ token cost savings over Full Frontier, and protects live demo reliability.

### Alternative E: Anthropic Claude Sonnet, Retired `gemini-2.5-pro`, or Gemini 2.5 Flash-Lite Instead of `mistral-small-2503` + `gemini-3.1-pro-preview`

*   **Pros**: Claude Sonnet (`$3.00 / $15.00`) widens the frontier price spread. Gemini 2.5 Flash-Lite (`$0.10 / $0.40`) avoids Mistral's `60 QPM` partner quota and 9-char `toolCallId` constraint. `gemini-2.5-pro` was the previous numeric thinking-budget frontier.
*   **Cons**: Claude Sonnet requires a third-party Anthropic EULA in `us-east5`. `gemini-2.5-pro` retired on 2026-10-20 (`404` on live Vertex). Replacing `mistral-small-2503` with `gemini-2.5-flash-lite` drops the open-weights Mistral family that anchors the air-gapped thesis in `DRAFT_v4.md`. Gemini 3.x thinking models deprecate `responseLogprobs`.
*   **Reason for Rejection**: The live pair is managed `mistral-small-2503` against active `gemini-3.1-pro-preview` (`location: 'global'`, `@google/genai@^3.1.0`, `thinkingConfig: { thinkingLevel: 'LOW' }`, `thoughtSignature` round-trip). Both models share one temperature-`0` structured JSON rubric for `decide()`, so the demo does not depend on a retired model id or on deprecated logprobs.

### Alternative F: Expose Raw DuckDB SQL Tools or Single-Winner Stage 3 Filtering

*   **Pros**: Fewer tool definitions and simpler Stage 4 input handling.
*   **Cons**: Raw LLM-generated SQL permits unbounded cyclic `gl_edge` traversals that blow past Vertex's `200,000 TPM` regional quota and creates a prompt-injection surface over untrusted log/PR strings. Filtering Stage 3 down to a single winning proposal before Stage 4 runs hides Stage 4's deterministic blast-radius rejection of `scale_out` against `PgBouncer` whenever `rollback_stateless_deploy` ranks #1.
*   **Reason for Rejection**: Parameterized, domain-scoped read-only tools enforce hard hop (`<= 3`), row (`LIMIT 50`), and byte (`<= 8 KB`) ceilings, and passing the full `ranked_candidates[]` array into Stage 4 visibly proves why technical validation and policy permission are distinct stages.

### Alternative G: Self-Hosting `Ministral-3-8B` on Cloud Run / GKE GPUs (`vLLM`) or Sharing the Host's Existing `~/.orbit/graph.duckdb`

*   **Pros**: GPU `vLLM` demonstrates private weights directly; sharing `~/.orbit/graph.duckdb` avoids building a second DuckDB container.
*   **Cons**: GPU provisioning (`NVIDIA L4`) adds cold-start delays and ~$500+/month idle GPU cost. Touching `~/.orbit/graph.duckdb` risks mutating or locking the developer's active local Torbit code-indexing database (`DuckDB v1.5.5`) and fails storage-version compatibility with DuckDB `2.0.0` (`v69`).
*   **Reason for Rejection**: The Cloud Run sidecar (`duckdb -readonly -serve`, `disable_ssl = true`, database baked into the image) isolates the demo from `~/.orbit/graph.duckdb` at `$0` idle compute cost.

### Alternative H: GKE `stackgen-web` `StatefulSet` for the Context Graph

*   **Pros**: A `5Gi` `standard-rwo` PVC on the `e2-highmem-4` node would survive image rollouts without rebuilding the seed, and spare RAM on that node looks free.
*   **Cons**: Pool taint `workload=sourcegraph:NoSchedule` rejects an untolerated pod. Workload Identity is off and node scopes omit `cloud-platform`, so Vertex from GKE needs a JSON key. Cloud Run cannot route to `ClusterIP` `34.118.224.0/20` without an internal load balancer and Direct VPC egress. Mounting an empty PVC on `/data` hides the baked database.
*   **Reason for Rejection**: The 2-container Cloud Run pod in `us-west1` serves the same image over pod localhost, with keyless IAM, no VPC connector, and no PVC. Rebuild the image to change seed data.

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Security & Trust Boundaries:**
    *   *Zero Execution Credentials & Zero Host DB Access:* Startup assertions in `src/control-plane/credentialGuard.ts` refuse to boot if `KUBECONFIG`, cluster-mutation tokens, or host `~/.orbit/graph.duckdb` paths are mounted; Cloud Run runs under a dedicated minimal service account granted **only** `roles/aiplatform.user` and `roles/datastore.user` (Firestore `RuntimeStateStore`) in `propane-galaxy-498403-n8`.
    *   *Container-Isolated Read-Only Context Graph:* `context_graph.duckdb` lives exclusively inside the `duckdb-context-graph` Docker image (`0444` permissions) served by foreground `duckdb -readonly -serve` (`disable_ssl = true`, `QUACK_TOKEN`, bind `127.0.0.1:9494` on Cloud Run).
    *   *Prompt-Injection Containment:* `sanitize_untrusted_strings` (`before_store_tool_result` hook) wraps untrusted log/PR/Jira fields in delimited data envelopes, and specialists can invoke only fixed Zod-validated parameter schemas—never raw SQL or shell commands.
    *   *Authenticated Ingress & WebSocket Tickets:* `POST /api/webhooks/incidents` validates an HMAC/Bearer demo token + `idempotencyKey`, and `GET /api/runtime/threads/{threadId}/stream` enforces Spec v0.2.0 single-use, 60-second TTL WebSocket stream tickets (`POST /api/runtime/auth/websocket-ticket`).
*   **Performance, Quotas & Cost Ceilings:**
    *   *Vertex Regional Rate Limiting:* `mistral-small-2503` quota is **60 QPM / 200,000 TPM per region**. Full Small binds `vertex_mistral_small_us` (`us-central1`, fallback `europe-west4`). Hybrid specialists bind `vertex_mistral_small_eu` (`europe-west4`, fallback `us-central1`). `vertexFetch.ts` keeps a `<= 45 QPM` bucket per region, at most 2 concurrent three-mode sessions, and signed golden-trace replay (`mode: 'recorded_vertex_replay'`) after a second `429`.
    *   *Latency, Memory & Zero-Idle Billing Targets:* End-to-end 5-stage run target is `<= 12s` on Full Small, `<= 18s` on Hybrid Tiered, and `<= 25s` on Full Frontier (`thinkingLevel: 'LOW'`). DuckDB Quack container queries complete in `<= 25 ms` p99; Cloud Run deploys with `--min-instances=0 --max-instances=1 --no-cpu-throttling --cpu-boost` and per-container limits of `1` CPU / `1Gi` (`$0.00/month` idle within GCP free tier, while keeping background CPU unthrottled during active incident runs).
    *   *Spend Circuit Breakers:* Hard runtime caps of `4` steps per specialist, `14` total LLM calls per run, and `55,000` total tokens per run abort runaway loops immediately with `COST_CEILING_BREACHED`.
*   **Observability, Rollout & Rollback Safety:**
    *   *Trace Separation:* Control-plane spans emit under `service.name = 'sre-control-plane'` with a dedicated 100%-sampled `agent_trace_id`, referencing customer workload traces from `ops.otel_traces` exclusively in `evidence_trace_ids[]`.
    *   *One `RuntimeStateStore`:* `--max-instances=1` keeps open WebSockets and `AbortController`s on one instance. Durable state is not the container filesystem. On Cloud Run the store is Firestore Native (`@google-cloud/firestore@^9.4.0`, database `(default)`): the 50 most recent `threads`, `thread_messages`, `thread_kv`, `incident_events`, and `kill_switch`. Boot reconciles any `running` thread to `failed` with reason `execution_lost`. Locally the same interface uses `./data/runtime_state.sqlite` on a Compose volume (`RUNTIME_STATE_DRIVER=sqlite`). `deploy-gcp.sh` enables `firestore.googleapis.com` and creates `(default)` if it is missing. `doctor:vertex` fails when that API or database is absent. Idle WebSocket connections close after 10 minutes so `--no-cpu-throttling` does not bill a forgotten tab.

## Risks & Mitigations

*   **Retired frontier model id.** `gemini-2.5-pro` retired on 2026-10-20. Mitigation: pin `gemini-3.1-pro-preview` at `location: 'global'`. `doctor:vertex` treats `404` as a failed preflight.
*   **Gemini 3 tool-call drops.** Multi-step calls omit `thoughtSignature` and the next turn `400`s. Mitigation: store the signature on `reasoningDetails` and send it back. Do not set `responseLogprobs`.
*   **Regional 60 QPM.** Six Mistral specialist threads in one region burst the partner quota. Mitigation: Full Small stays in `us-central1`; Hybrid specialists stay in `europe-west4`; second `429` switches that mode to recorded replay.
*   **Scale-to-zero amnesia.** A sqlite file on Cloud Run `tmpfs` disappears with the instance, so Approve returns `404`. Mitigation: Firestore Native holds threads, messages, KV, events, and the kill switch.
*   **Quack process exits at boot.** `CALL quack_serve(...)` returns, then `-no-stdin` ends PID 1. A public bind defaults to TLS while the client sends plain HTTP. Mitigation: foreground `-serve`, `disable_ssl = true`, and `DISABLE_SSL true` on `ATTACH`.
*   **Host DuckDB write.** `user-torbit` `index` with default `db` opens `~/.orbit/graph.duckdb`. Mitigation: every `index` and `run_sql` passes `db: sre-standard-agent-demo/.cache/torbit-code.duckdb`.
*   **Stage 2 stall.** `stopOnResponse: true` skips `sessionStop` on a plain-text reply. Mitigation: `stopOnResponse: false` and `fail_closed_specialist_peer`.
*   **GKE path looks free and is not.** Taint, missing Workload Identity, and unroutable `ClusterIP` block a sidecar on `stackgen-web`. Mitigation: Cloud Run pod localhost only (Alternative H).

--------------------------------------------------------------------------------

### Additional Resources

*   [Standard Agent Specification v0.2.0](https://standardagentspec.org/llms.txt) (`@standardagents/spec` `0.45.4`)
*   [Google Cloud Vertex AI — Mistral Partner Models (`mistral-small-2503`)](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/partner-models/mistral)
*   [DuckDB 2.0 Documentation — Docker Container & Quack Remote Protocol (`-serve`)](https://duckdb.org/docs/2.0/quack/overview.html)
*   [GitLab Orbit Architecture & Property Graph Schema](https://docs.gitlab.com/orbit/how-it-works/)
*   Workspace Architecture Context: [`research/eval/sre-domain-model/DRAFT_v4.md`](../../../research/eval/sre-domain-model/DRAFT_v4.md) and [`sre-standard-agent-demo/concepts_brief.md`](../../concepts_brief.md)

### Future Improvements

*   **Air-Gapped `vLLM` Provider Swap (`Ministral-3-8B` + LoRA):** Add a 30-line `VllmOpenAIProvider` implementing `LLMProviderInterface` to compare untuned managed `mistral-small-2503` against an SRE-LoRA-adapted `Ministral-3-8B` running inside a private VPC with zero external egress.
*   **Live Gate 2 Ephemeral Sandbox Integration:** Connect Stage 4's `GateValidator` port to an isolated ephemeral environment runner (distinct from pull-request preview lifecycles) with explicit TTL and orphan-reaper controls.
*   **ClickHouse Scale-Out Adapter:** A later `ClickHouseGraphRepository` can map `ops.*` to `MergeTree` / `ReplacingMergeTree` using the commented DDL in `README.md`, after live OTel volume outgrows one DuckDB file.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Cursor Native Model Routing & Execution Playbook

Per official Cursor Models documentation (`cursor.com/docs/models-and-pricing#cursor-models`, `cursor.com/docs/models/cursor-composer-2-5`, `cursor.com/docs/models/grok-4-7`, and `cursor.com/docs/subagents`), Cursor's native model pool consists of **Grok 4.7**, **Composer 2.5 / Composer 2.5 (Fast)**, **Grok 4.6**, and **Grok 4.5** (plus **Auto — Cost mode**). All draw from the included Cursor Models pool without incurring third-party API token surcharges, and Cursor subagents can run in parallel across isolated contexts when each task receives an explicit file boundary and contract packet.

To maximize implementation accuracy, context hygiene (`<= 60k` input tokens per task, well inside Composer 2.5's `200k` and Grok 4.7's `256k` windows), and turnaround speed after EGM handoff, execute the build in **five dependency-ordered waves** mapped to the specific Cursor native model built for each workload:

| Wave | Workstream | Assigned Cursor Native Model | Why This Cursor Native Model Fits | Required Context Packet & Torbit Query Input | Gate Command & Mandatory Torbit Sync |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Wave 1 (Foundation & Contracts)** | Project toolchain, Zod v4 contracts, ports, `providers.ts`, Vertex pricing | **Grok 4.7** (`grok-4.7-xhigh-fast`) | Locks type-level invariants across all three rings; self-verifies `@standardagents/spec` `0.45.4` + `zod@^4.0.0` type compatibility before parallel fan-out begins. | `./docs/designs/sre-standard-agent-demo.md` (Technical Plan §§1, 3, 4, 5) | `npm install && npm run typecheck` -> **Parent runs `user-torbit` `index` (`Checkpoint 1`)** |
| **Wave 2A (Parallel Subagent 1: Containerized DuckDB 2.0 Graph)** | `Dockerfile.duckdb`, seed SQL, `DuckDBQuackGraphRepository`, `context-graph.test.ts` | **Composer 2.5 (Fast)** (`composer-2.5-fast`) | Tuned via RL on Cursor file/terminal loops; rapidly iterates Dockerized DuckDB 2.0 seed SQL, Quack `:9494` client queries, and `node --test` assertions without touching host `~/.orbit/graph.duckdb`. | Query `user-torbit` `run_sql` for `ReadOnlyContextGraphPort` & schema symbols (`start_line`–`end_line`) + `./docs/designs/sre-standard-agent-demo.md` (§2 DDL). *Read-only Torbit access; never touch `~/.orbit/graph.duckdb`.* | `npm run build:duckdb && docker compose up -d duckdb-context-graph && node --test tests/context-graph.test.ts` |
| **Wave 2B (Parallel Subagent 2: Ring 3 Control Plane)** | Credential guard, `RuntimeStateStore`, Gate 1, policy engine, actuation check, `control-plane-stages.test.ts` | **Grok 4.7** (`grok-4.7-xhigh-fast`) | Highest self-verification in the Cursor native pool for transactional state machines, TOCTOU race conditions, and deterministic security invariants. | Query `user-torbit` `run_sql` for `ControlPlanePort` & Zod decision types + `./docs/designs/sre-standard-agent-demo.md` (§4.1–§4.3). *Read-only Torbit access; do not call `index`.* | `node --test tests/control-plane-stages.test.ts` |
| **Wave 2C (Parallel Subagent 3: Ring 2 Runtime & Vertex Wire)** | Vertex transport, Mistral + Gemini providers, step loop, `src/server.ts`, `httpWsServer.ts`, `mistral-wire-normalizer.test.ts` | **Grok 4.7** (`grok-4.7-xhigh-fast`) | Handles subtle wire-protocol state (SSE chunk framing, bidirectional ID maps, `AbortController` propagation, Spec v0.2.0 hook snapshot rules). | Query `user-torbit` `run_sql` for `TelemetrySinkPort` & `SreStreamEventSchema` + `./config/vertex-pricing.json` + `./docs/designs/sre-standard-agent-demo.md` (§§3, 5, 6). *Read-only Torbit access; do not call `index`.* | `node --test tests/mistral-wire-normalizer.test.ts` -> **After 2A+2B+2C join, parent runs `user-torbit` `index` (`Checkpoint 2`)** |
| **Wave 3 (Ring 1 Portable Standard Agent Package)** | Models, JSON graph tools, four hooks, prompts, handlers, entry agents, `PackedExports`, `ring1-isolation.test.ts` | **Composer 2.5 (Fast)** (`composer-2.5-fast`) | Excels at multi-file TypeScript authoring against already-locked interfaces (`src/contracts/`) with fast compiler feedback. | Query `user-torbit` `run_sql` (`DEFINES` / `CALLS` across `src/contracts/*`) + `./docs/designs/sre-standard-agent-demo.md` (§§3, 4) | `node --test tests/ring1-isolation.test.ts` -> **Parent runs `user-torbit` `index` (`Checkpoint 3`)** |
| **Wave 4 (CTO WebUI & Interactive Visual Verification)** | Browser 5-stage pipeline UI, 3-mode cost strip, webhook drawer, Red Button, `e2e-presets.test.ts`, `cursor-ide-browser` | **Composer 2.5 (Fast)** (`composer-2.5-fast`) | Native browser-tool + CSS/DOM iteration speed makes single-page streaming dashboard construction and live visual verification fast. | Query `user-torbit` `run_sql` for `httpWsServer` route handlers & `SreStreamEventSchema` variants + `./docs/designs/sre-standard-agent-demo.md` (§6 + CUJs 1–3) | `MOCK_VERTEX=1 npm test` + live browser check -> **Parent runs `user-torbit` `index` (`Checkpoint 4`)** |
| **Wave 5 (Independent Torbit Graph Audit, Vertex Live Probe & GCP Deploy)** | Torbit import/call audit, `doctor:vertex`, Docker build, Cloud Run deploy only | **Grok 4.6** (`cursor-grok-4.6-high-fast`) then **Grok 4.7** (`grok-4.7-xhigh-fast`) | Using Grok 4.6 with fresh context over the freshly indexed Torbit property graph verifies structural relationships objectively before Grok 4.7 deploys. | Fresh `user-torbit` `run_sql` call/import graph + `./docs/designs/sre-standard-agent-demo.md` (Non-Functional Requirements + Verification Plan) | `npm run doctor:vertex && npm test` |

*   **Prompting Guardrails for Every Cursor Native Model Wave:**
    1.  Write only under `/Users/swami/Documents/Shipyard/sre-standard-agent-demo/`. Every `user-torbit` `index` and `run_sql` sets `db` to `/Users/swami/Documents/Shipyard/sre-standard-agent-demo/.cache/torbit-code.duckdb`. Never pass `~/.orbit/graph.duckdb` and never omit `db` (the default writes that file).
    2.  Pin `zod@^4.0.0`, `@google/genai@^3.1.0`, `@google-cloud/firestore@^9.4.0`, and Node `>=22.18.0` (`node:sqlite`).
    3.  Do not install `@standardagents/{builder,openai,google,client}`. Ring 1 imports `@standardagents/spec`, `zod`, and `../../contracts/*` only, and reads URLs with `state.instanceEnv`.

### Torbit MCP (`user-torbit`) Timely Indexing & Structural Inference Protocol

`user-torbit` snapshots source at index time and has no file watcher. Use it for TypeScript relationship queries only. The incident graph stays in the `duckdb-context-graph` container.

1.  **Database path:**
    *   Every `index` and `run_sql` call passes `db: "/Users/swami/Documents/Shipyard/sre-standard-agent-demo/.cache/torbit-code.duckdb"` (gitignored). Do not point Torbit at `context_graph.duckdb` or at `~/.orbit/graph.duckdb`.
    *   `index` `path` is `"/Users/swami/Documents/Shipyard"` (git root). `src/`, `scripts/`, `web/`, and `tests/` must not be gitignored. `.cache/` is gitignored, so the code graph file itself is not indexed as source.
    *   If a query returns 0 rows for a file that exists on disk and is still untracked, use `Grep` / `Read`. Do not treat that as proof the symbol is absent.
    *   `gl_edge` has no `project_id` and no `file_path`. Join definitions on `(source_id, source_kind)` and `(target_id, target_kind)`. `CALLS` is `Definition → Definition` or `Definition → ImportedSymbol` (`source_kind = 'Definition'`). `IMPORTS` is `File → ImportedSymbol`. Do not expect `CALLS` edges onto a TypeScript `Interface` (tree-sitter emits none). Scope files through the definition or file row: `repo_path = '/Users/swami/Documents/Shipyard'` and `path` / `file_path LIKE 'sre-standard-agent-demo/%'`, `LIMIT 40`.
2.  **Single-Writer Re-Indexing Cadence (Checkpoints 1–4):**
    *   **Only the parent orchestrator** calls `user-torbit` `index` with `path: "/Users/swami/Documents/Shipyard"`, `db: "/Users/swami/Documents/Shipyard/sre-standard-agent-demo/.cache/torbit-code.duckdb"`, and `stats: true`, at the end of Wave 1, the Wave 2 join, Wave 3, and Wave 4.
    *   Parallel subagents in Waves 2A, 2B, and 2C execute `user-torbit` `run_sql` concurrently (`READ_ONLY`) and **must never invoke `index`** while sibling subagents are active.
    *   After each `index` call, the parent verifies index freshness in one `run_sql` batch checking `_orbit_manifest.last_indexed_at` and `COUNT(*)` of indexed files under `sre-standard-agent-demo/%`.
3.  **Required Structural Relationship Queries Across Build & Audit Waves:**
    *   *Symbol & Line-Range Lookup Before `Read` (Waves 2–4):* Subagents query `gl_definition` (`WHERE m.repo_path = '/Users/swami/Documents/Shipyard' AND d.file_path LIKE 'sre-standard-agent-demo/src/contracts/%'`) to obtain exact `file_path`, `start_line`, and `end_line` locators for shared schemas and ports, reading targeted line slices rather than dumping full files into context.
    *   *Caller & Blast-Radius Inference (`CALLS` + `IMPORTS`):* Before modifying any shared port method or event union variant, agents query `gl_edge` (`relationship_kind IN ('CALLS', 'IMPORTS')`) joining on `(source_id, source_kind)` and `(target_id, target_kind)` as specified above to enumerate every downstream caller across `src/runtime/`, `src/control-plane/`, `src/agent-pkg/`, and `web/`.
    *   *Wave 5 Architectural Purity & Wiring Proof (`Grok 4.6`):* After `Checkpoint 4`, the independent `Grok 4.6` auditor runs two mandatory `user-torbit` `run_sql` audits over the TypeScript codebase: (a) **Ring 1 Import Purity** on `gl_imported_symbol` (`file_path LIKE 'sre-standard-agent-demo/src/agent-pkg/%'`) proving zero imports outside `@standardagents/spec`, `zod`, and `../../contracts/*`; and (b) **Cross-Ring Call Graph** on `gl_edge` (`relationship_kind = 'CALLS'`) proving every method on `ReadOnlyContextGraphPort`, `ControlPlanePort`, and `TelemetrySinkPort` has both a concrete implementation in Ring 2/3 and a caller in Ring 1/2 (catching dead or unwired handlers).

---

### Target Files to Create/Modify

*(All paths below are relative to `/Users/swami/Documents/Shipyard/sre-standard-agent-demo/`. Zero existing files in `/Users/swami/Documents/Shipyard/` and zero existing DuckDB files are modified or deleted.)*

#### 1. `./package.json` ([Create])

*   **Type / Scope**: Node 22+ ESM Package Manifest · **Model**: `Grok 4.7` (Wave 1)
*   **Proposed Changes**: Declare `"type": "module"`, `"private": true`, `"engines": { "node": ">=22.18.0" }`, runtime dependencies (`@standardagents/spec` `0.45.4`, `zod` `^4.0.0`, `@duckdb/node-api` `2.0.0-r.1`, `@google/genai` `^3.1.0`, `@google-cloud/firestore` `^9.4.0`, `google-auth-library` `^10.0.0`, `ws` `^8.18.0`), devDependencies (`typescript` `^5.9.0`, `esbuild` `^0.25.0`, `@types/node` `^22.10.0`, `@types/ws` `^8.5.0`), and scripts: `typecheck`, `build:duckdb`, `doctor:vertex`, `build:web`, `build`, `dev` (`node --experimental-strip-types src/server.ts`), `start`, `test`, `deploy:cloudrun`. No GKE deploy script.

#### 2. `./tsconfig.json` ([Create])

*   **Type / Scope**: TypeScript Compiler Configuration · **Model**: `Grok 4.7` (Wave 1)
*   **Proposed Changes**: `"target": "ES2023"`, `"module": "NodeNext"`, `"moduleResolution": "NodeNext"`, `"verbatimModuleSyntax": true`, `"rewriteRelativeImportExtensions": true`, `"strict": true`, `"noUncheckedIndexedAccess": true`, `"rootDir": "."`, `"include": ["src/**/*", "scripts/**/*", "tests/**/*"]`. `web/` stays on `./web/tsconfig.json` (DOM lib). Relative imports in `src/` and `tests/` use the `.ts` extension so `node --test` on Node `>=22.18.0` can strip types.

#### 2a. `./src/server.ts` ([Create])

*   **Type / Scope**: Process entry · **Model**: `Grok 4.7` (`grok-4.7-xhigh-fast`, Wave 2C)
*   **Proposed Changes**: Import `httpWsServer`, call `listen(process.env.PORT || 8080)`, and run `assertZeroClusterCredentials` plus `RuntimeStateStore.reconcileExecutionLost()` before accept. This is the file `Dockerfile` `CMD` and `npm start` execute. No listen logic lives only inside a test.

#### 2b. `./web/tsconfig.json` ([Create])

*   **Type / Scope**: WebUI TypeScript config · **Model**: `Composer 2.5 (Fast)` (`composer-2.5-fast`, Wave 4)
*   **Proposed Changes**: `"lib": ["ES2023", "DOM"]`, `"module": "ESNext"`, `"strict": true`, `"include": ["./**/*.ts"]`. `npm run typecheck` runs `tsc -p tsconfig.json` and `tsc -p web/tsconfig.json`.

#### 3. `./.gitignore` and `./.dockerignore` ([Create])

*   **Type / Scope**: Git & Container Ignore Rules · **Model**: `Grok 4.7` (Wave 1)
*   **Proposed Changes**: Ignore `node_modules/`, `dist/`, `data/*.sqlite*`, `data/*.duckdb.wal`, `.cache/`, `.env*`, and `*-credentials.json` in `.gitignore`; ignore host `node_modules/` (forcing Linux native `@duckdb/node-bindings-linux-x64` install inside Docker), `data/*.sqlite*`, and `.git/` in `.dockerignore`.

#### 4. `./config/vertex-pricing.json` ([Create])

*   **Type / Scope**: Static Model & Quota Catalog · **Model**: `Grok 4.7` (Wave 1)
*   **Proposed Changes**: Define dated (`2026-11-11`) pricing, regional routing, and quota ceilings for `mistral-small-2503` (`us-central1` primary, `europe-west4` fallback, `$0.10` input / `$0.30` output per 1M, `qpmLimit: 45`, `tpmLimit: 160000`, `roleLabel: "untuned-managed baseline"`) and `gemini-3.1-pro-preview` (`location: 'global'`, `$2.00` uncached input / `$0.20` cached input / `$12.00` output per 1M, `thinkingLevel: 'LOW'`, `roleLabel: 'frontier managed'`). Mistral entries name `vertex_mistral_small_us` and `vertex_mistral_small_eu` with opposite primary regions.

#### 5. `./src/contracts/schemas.ts` ([Create])

*   **Type / Scope**: Pure Cross-Ring Zod v4 Contracts · **Model**: `Grok 4.7` (Wave 1)
*   **Proposed Changes**: Export canonical Zod v4 schemas and inferred TypeScript types: `ExecutionModeSchema` (`'small' | 'hybrid' | 'frontier'`), `PolicyPackIdSchema` (`'v1-level2-default' | 'v2-level3-reversible'`), `ActionClassSchema` (10 closed classes split into 6 reversible and 4 forever-human), `IncidentPhaseSchema`, `SpecialistFindingSchema`, `CandidateProposalSchema`, `RankedCandidatesResultSchema`, `Gate1ValidationResultSchema`, `PolicyDecisionSchema`, `RedButtonStateSchema`, `LlmTelemetryTickSchema`, and `SreStreamEventSchema` with exactly these 9 `snake_case` literals: `stage_changed`, `specialist_handoff`, `decision_ranked`, `gate1_validated`, `policy_evaluated`, `telemetry_llm_call`, `control_red_button`, `actuation_simulated`, `symptom_checked`. `CandidateProposalSchema` uses `action_classes` (array, min 1) and `symptom_metric` (the four metric names), not `action_class` or a SQL string. Forever-human literals are the four names `modify_stateful_db_config`, `modify_iam_policy`, `delete_storage`, `modify_network_acl` — not a `forever_human_*` wildcard.

#### 6. `./src/contracts/ports.ts` and `./src/contracts/providers.ts` ([Create])

*   **Type / Scope**: Ports and provider factory descriptors · **Model**: `Grok 4.7` (`grok-4.7-xhigh-fast`, Wave 1)
*   **Proposed Changes**:
    *   `ports.ts`: `ReadOnlyContextGraphPort` (7 query methods + `getSnapshotMetadata()`), `ControlPlanePort` (`validateCandidatesGate1`, `evaluatePolicyStage5`, `getRedButtonState`, `tripRedButton`, `resetRedButton`, `runAtomicActuationCheck`), `TelemetrySinkPort` (`recordLlmCall`, `emitIncidentEvent`).
    *   `providers.ts`: `ProviderFactory` and `DecisionProviderFactory` objects whose `fetch` implementation is injected by Ring 2. `defineModel({ provider })` and `state.decide({ provider })` receive these functions. No `@duckdb/node-api`, `node:sqlite`, or `@google/genai` import in this file.
    *   Ring 1 reads `CONTROL_PLANE_BASE_URL` with `state.instanceEnv`, then `POST`s JSON to `/api/context-graph/query/:method`.

#### 7. `./Dockerfile.duckdb` and `./scripts/seed-context-graph.sql` ([Create])

*   **Type / Scope**: Dedicated DuckDB 2.0 Quack Server Container & Graph Seed SQL · **Model**: `Composer 2.5 (Fast)` (Wave 2A)
*   **Proposed Changes**: Two-stage image (builder `debian:bookworm-slim` copies `/duckdb` from `duckdb/duckdb:2.0.0`; the official image is distroless). It stays isolated from `~/.orbit/graph.duckdb` and runs `./scripts/seed-context-graph.sql` during `docker build` to create `/data/context_graph.duckdb` (`chmod 0444`): execute `orbit.*` (`_orbit_manifest`, `gl_file`, `gl_definition`, `gl_edge`) and `ops.*` DDL (§§2.1–2.2), populate two AST snapshots (`sha_417` with `MAX_POOL_SIZE = 40` and `sha_418` with `MAX_POOL_SIZE = 80` across `src/db/pool.ts`, `src/db/client.ts`, `src/handlers/checkout.ts`, and `k8s/deployment.yaml`), populate `ops.graph_nodes`, `ops.graph_edges`, `ops.otel_traces` (18.4% 5xx + `PgBouncer max_client_conn saturation`), `ops.otel_logs`, `ops.otel_metrics`, and `ops.ci_pipeline_logs` (`MOCK_DB=true` on pipeline `#8812`, plus `jira:PLAT-1092` `PgBouncer max_client_conn = 200` with `40` sibling-reserved connections, `runbook:RB-DB-04`, and Preset B IAM/DB nodes), assert 100% cross-schema natural-key join integrity at build time, Preset B seed rows: `dbproxy:pgbouncer-orders` and `iam:cloudsql-orders-admin`. Container command is foreground `duckdb -readonly -init /etc/duckdb/init.sql /data/context_graph.duckdb -serve` with `disable_ssl = true` and no `-no-stdin`. `INSTALL quack;` runs in the builder before the database is frozen `0444`.

#### 8. `./src/graph/duckdbQuackGraphRepository.ts` ([Create])

*   **Type / Scope**: Remote Read-Only DuckDB 2.0 Quack Client Repository · **Model**: `Composer 2.5 (Fast)` (Wave 2A)
*   **Proposed Changes**: Implement `ReadOnlyContextGraphPort` connecting `@duckdb/node-api` (`2.0.0-r.1` in `:memory:` client mode) to the containerized `duckdb-context-graph` server via `ATTACH 'quack:...' AS ctx (TOKEN ..., DISABLE_SSL true)` (`CONTEXT_GRAPH_QUACK_URL`). Implement parameterized SQL queries for all 7 specialist read tools plus Stage 4 dependency/capacity lookups using bounded `WITH RECURSIVE` CTEs (`depth < 3 AND NOT list_contains(visited, next_id)`), `LIMIT 50`, `8,192`-byte JSON truncation with `truncated: boolean` metadata, and wall-clock `graph_query_ms` measurement.

#### 9. `./docker-compose.yml` ([Create])

*   **Type / Scope**: Local two-container Compose (no Kubernetes manifest) · **Model**: `Composer 2.5 (Fast)` (`composer-2.5-fast`, Wave 2A)
*   **Proposed Changes**: Compose services `duckdb-context-graph` (`:9494`, plain HTTP, `QUACK_TOKEN`) and `sre-agent-runtime` (`:8080`, `depends_on` healthy sidecar). Mount `./data` for `runtime_state.sqlite` only. No bind mount of `~/.orbit`. No Kubernetes manifest in this PoC.

#### 10. `./src/control-plane/credentialGuard.ts` ([Create])

*   **Type / Scope**: Zero-Credential & Host-DB Trust Boundary · **Model**: `Grok 4.7` (Wave 2B)
*   **Proposed Changes**: Export `assertZeroClusterCredentials(env: NodeJS.ProcessEnv)` checking that `KUBECONFIG`, `TF_TOKEN_*`, cluster write secrets, and any path referencing `~/.orbit/graph.duckdb` are absent from runtime/tool environments, returning a signed `CredentialAttestation` (`credential_realm: 'simulated_zero_cluster_creds'`).

#### 11. `./src/control-plane/runtimeStateStore.ts` ([Create])

*   **Type / Scope**: `RuntimeStateStore` · **Model**: `Grok 4.7` (`grok-4.7-xhigh-fast`, Wave 2B)
*   **Proposed Changes**: One interface for `threads`, `thread_messages`, `thread_kv`, `incident_events`, `websocket_tickets` (60s, single use), and `kill_switch` (`red_button_generation`, `status`, `actor`, `reason`, `updated_at`). Driver `firestore` uses `@google-cloud/firestore@^9.4.0` transactions when `RUNTIME_STATE_DRIVER=firestore`. Driver `sqlite` uses `node:sqlite` `DatabaseSync` on `./data/runtime_state.sqlite`. Retain 50 newest runs. `reconcileExecutionLost()` marks leftover `running` threads `failed`. `runAtomicActuationCheck()` is the Stage 5 transaction (proposal hash, generation, snapshot hash).

#### 12. `./src/control-plane/gate1Validator.ts` ([Create])

*   **Type / Scope**: Deterministic Stage 4 Validator · **Model**: `Grok 4.7` (Wave 2B)
*   **Proposed Changes**: Implement `Gate1Validator` evaluating every candidate in `ranked_candidates[]` against `ReadOnlyContextGraphPort`: verify target node/SHA existence, simulate downstream `PgBouncer` connection math (`replicas * deployed_pool_size + reserved_other_services <= max_client_conn`), check AST file list between `sha_417` and `sha_418` for stateful DB migrations, reject `scale_out(6)` on `sha_418` (`6 * 80 + 40 = 520 > 200`, citing `jira:PLAT-1092`), pass `rollback_stateless_deploy(sha_417)` (`3 * 40 + 40 = 160 <= 200`), pass syntax validation on Preset B's stateful/IAM diff, and attach explicit `gate2_ephemeral_status: 'not_run_poc'` and `gate3_canary_status: 'not_run_poc'`.

#### 13. `./src/control-plane/policyEngine.ts` ([Create])

*   **Type / Scope**: Pure Stage 5 Policy-as-Code Engine · **Model**: `Grok 4.7` (Wave 2B)
*   **Proposed Changes**: Implement pure `evaluatePolicy(candidate, validation, packId, redButton, snapshotHash): PolicyDecision`: preempt with `deny` (`KILL_SWITCH_TRIPPED`) whenever `redButton.status === 'TRIPPED'`; classify `forever_human_*` and unknown action classes permanently as `require_human` (`max_autonomy_level: 2`) regardless of `packId`; require non-empty `predeclared_undo_command` on reversible classes; return `require_human` under `v1-level2-default` and bounded `allow` for `rollback_stateless_deploy` / `toggle_feature_flag` under `v2-level3-reversible`, computing deterministic SHA-256 `input_snapshot_hash` and `policy_pack_version`.

#### 14. `./src/control-plane/simulatedEffectRunner.ts` ([Create])

*   **Type / Scope**: Atomic Stage 5 Simulated Actuation & Symptom Check · **Model**: `Grok 4.7` (Wave 2B)
*   **Proposed Changes**: Implement `SimulatedEffectRunner`: call `RuntimeStateStore.runAtomicActuationCheck()` (proposal hash, `red_button_generation`, `context_snapshot_hash`). On success write `actuation_simulated` (`dispatched: false`, `cluster_mutations: 0`) and one `symptom_checked` from `symptom_metric`. No compensation-undo function.

#### 15. `./src/runtime/providers/vertexFetch.ts` ([Create])

*   **Type / Scope**: GCP ADC OAuth2, Rate Limiter & Abort Transport · **Model**: `Grok 4.7` (Wave 2C)
*   **Proposed Changes**: Wrap native `fetch` with `GoogleAuth` (`https://www.googleapis.com/auth/cloud-platform`) auto-refreshing 60-minute OAuth2 tokens, per-region token-bucket rate limiting (`45 QPM` / `160K TPM`), automatic `us-central1` -> `europe-west4` regional failover for `mistral-small-2503`, active `AbortController` registration per `runId` / `threadId` so `tripRedButton()` aborts in-flight SSE streams in `< 500 ms`, and deterministic fallback to `./scripts/golden-traces.json` when `MOCK_VERTEX=1` or when live regional Vertex returns persistent `429`.

#### 16. `./src/runtime/providers/vertexMistralProvider.ts` ([Create])

*   **Type / Scope**: Standard Agent Spec v0.2.0 Mistral Provider (`LLM` + `Decision`) · **Model**: `Grok 4.7` (Wave 2C)
*   **Proposed Changes**: Implement `LLMProviderInterface` (`specificationVersion: '1'`, `:streamRawPredict` SSE parser) and `DecisionProviderInterface` (`kind: 'decision'`, `:rawPredict` temperature-`0` rubric JSON evaluator) for `mistral-small-2503`. Strip `@version` suffixes, coalesce adjacent same-role turns to satisfy Mistral's strict `user`/`assistant` alternation validator, translate 36-char UUID `toolCallId`s bidirectionally to 9-char alphanumeric `[a-zA-Z0-9]{9}` IDs, catch malformed JSON tool arguments without crashing the step loop (incrementing `malformed_tool_calls`), and tag `decide()` outputs with `probability_source: 'structured_rubric'`.

#### 17. `./src/runtime/providers/vertexGeminiProvider.ts` ([Create])

*   **Type / Scope**: Gemini 3.1 Pro provider · **Model**: `Grok 4.7` (`grok-4.7-xhigh-fast`, Wave 2C)
*   **Proposed Changes**: `new GoogleGenAI({ vertexai: true, project, location: 'global' })`, `thinkingConfig: { thinkingLevel: 'LOW' }`, copy `thoughtSignature` into `reasoningDetails` and replay it, map `functionCall` / `functionResponse`, honor `AbortSignal`, read `usageMetadata`. `decide()` uses the shared temperature-`0` JSON rubric (`probability_source: 'structured_rubric'`). Do not set `responseLogprobs`.

#### 18. `./src/runtime/telemetryCollector.ts` ([Create])

*   **Type / Scope**: Multi-Thread Cost, Latency & Circuit-Breaker Meter · **Model**: `Grok 4.7` (Wave 2C)
*   **Proposed Changes**: Aggregate parent, child subagent, and `decide()` invocations per `run_id`, calculate exact USD cost from `./config/vertex-pricing.json`, bridge `telemetry_llm_call` events to the root incident journal and WebSocket subscribers, track quality counters (`malformed_tool_calls`, `out_of_scope_tool_attempts`, `step_cap_hits`, `http_429_retries`), and trip `COST_CEILING_BREACHED` if a run exceeds `14` LLM calls or `55,000` total tokens. Hybrid vs. Frontier comparison reflects 100% of multi-agent spend.

#### 19. `./src/runtime/specHost.ts` ([Create])

*   **Type / Scope**: Scoped Standard Agent Spec v0.2.0 Execution Engine · **Model**: `Grok 4.7` (Wave 2C)
*   **Proposed Changes**: Implement the v0.2.0 runtime contract (`0.2.0/infrastructure/runtime`): per-thread single-step mutex, prompt step loop (`drain queue -> interpolate prompt -> after_system_message -> history snapshot -> filter_messages -> provider transform -> prefilter_llm_history -> stream model -> persist assistant -> sequential tool execution with Zod validation & tool hooks -> evaluate sessionStop / stopTool / stopOnResponse / maxSteps`), handler turn execution (`defineHandler`), human turn parking (`awaiting_human`), child subagent spawning (`parentCommunication: 'implicit'`, `scopedEnv`, `terminate()`), `ThreadState.decide()`, and accurate `status.reason` reporting (`max_side_steps`, `aborted_by_user`). Explicitly return structured `501` errors if out-of-scope `state.runCode` is called.

#### 20. `./src/runtime/httpWsServer.ts` ([Create])

*   **Type / Scope**: Spec Thread Client API, Webhook Bootstrap & Static Server · **Model**: `Grok 4.7` (Wave 2C)
*   **Proposed Changes**: Listen on `process.env.PORT || 8080` via `src/server.ts`. Mount all 13 Thread Client routes under `/api/runtime` (list, get, patch, delete thread; list and delete message; `GET .../fs/:path`; ticket; stop; stream). Close a stream after 10 minutes without a client frame. Also mount `GET /api/demo/config`, `GET /api/incidents`, `GET/POST /api/incidents/:runId/events`, `GET/POST /api/control-plane/red-button`, `POST /api/context-graph/query/:method`, Gate 1 / policy / actuate posts, `GET /healthz/ready`, and `./dist/web`.

#### 21. `./src/agent-pkg/models/vertexModels.ts` ([Create])

*   **Type / Scope**: Ring 1 Standard Agent Model Definitions · **Model**: `Composer 2.5 (Fast)` (Wave 3)
*   **Proposed Changes**: Export `vertex_mistral_small_us`, `vertex_mistral_small_eu`, and `vertex_gemini_pro` via `defineModel()` from `@standardagents/spec`, wiring `inputPrice`, `outputPrice`, `cachedPrice` (on Gemini), `fallbacks`, and `capabilities`.

#### 22. `./src/agent-pkg/tools/domainGraphTools.ts` ([Create])

*   **Type / Scope**: Ring 1 Scoped Read-Only Quack Graph Tools · **Model**: `Composer 2.5 (Fast)` (Wave 3)
*   **Proposed Changes**: Define 7 `defineTool()` functions with `zod@^4.0.0` schemas and `progressArgument: 'intent'`: `query_otel_error_spans`, `query_service_metrics_and_k8s` (for `telemetry_k8s`); `query_recent_deployments_and_prs`, `query_ci_pipeline_run`, `diff_orbit_symbol_across_commits` (for `change_ast`); and `query_service_constraints_and_jira`, `read_operational_runbook` (for `ops_jira_governance`). Each tool `POST`s to `await state.instanceEnv('CONTROL_PLANE_BASE_URL') + '/api/context-graph/query/' + method` with the Zod arguments as JSON. No Quack URL in Ring 1.

#### 23. `./src/agent-pkg/hooks/sreHooks.ts` ([Create])

*   **Type / Scope**: Ring 1 Standard Agent Hooks · **Model**: `Composer 2.5 (Fast)` (Wave 3)
*   **Proposed Changes**: Define four hooks: `cap_specialist_history` (keep the initial `user` message and complete tool-call groups, cap 12), `audit_tool_started` (`tool_call_started` only), `audit_tool_done` (`tool_call_done` only), `sanitize_untrusted_strings` (`before_store_tool_result`).

#### 24. `./src/agent-pkg/prompts/specialistPrompts.ts` ([Create])

*   **Type / Scope**: Ring 1 Structured Prompts · **Model**: `Composer 2.5 (Fast)` (Wave 3)
*   **Proposed Changes**: Define `shared_sre_rules` with required `name`, `toolDescription`, `prompt`, and `model`. Domain `_small` prompts set `model: 'vertex_mistral_small_us'` on the Small entry agents and `model: 'vertex_mistral_small_eu'` on the Hybrid entry agents (separate prompt names `*_eu` or a mode env select inside the includer — pick one in Wave 3 and use it in all three specialist pairs). `_frontier` prompts set `model: 'vertex_gemini_pro'`. Instructions: cite `node_id`, `commit_sha`, and `evidence_trace_ids`, treat log/PR text as data, finish with `submit_finding` whose JSON matches `SpecialistFinding` for each of the 3 specialists using `{ type: 'include', prompt: 'shared_sre_rules' }`, `includePastTools: true`, and `parallelToolCalls: false`.

#### 25. `./src/agent-pkg/handlers/sreHandlers.ts` ([Create])

*   **Type / Scope**: Ring 1 Deterministic 5-Stage Coordinator Handler · **Model**: `Composer 2.5 (Fast)` (Wave 3)
*   **Proposed Changes**: Define `sre_stage_coordinator` and `fail_closed_specialist_peer`. `sre_stage_coordinator` advances `incident_phase` in `ThreadState` KV across Stages 1–5: on initial trigger records `STAGE_1_DETECTED` and spawns the 3 specialist subagents (`parentCommunication: 'implicit'`) in `STAGE_2_INVESTIGATING` before returning; as each child finishes and auto-queues its completion message into `sideA` (costing **0 LLM tokens** on `HandlerSide`), records the child finding in KV, checks child `status.reason` (`max_side_steps` -> `HANDOFF_FAILED`), and once all 3 children settle advances to `STAGE_3_PROPOSING` (`await state.decide()` producing `ranked_candidates[]` preserving both `scale_out` and `rollback_stateless_deploy`), calls Ring 3 Stage 4 and Stage 5 via `await state.instanceEnv('CONTROL_PLANE_BASE_URL')`, parks on `sideB` (`HumanSide`) when `decision === 'require_human'`, and on inbound `sideB` approval (or Level 3 `allow`) triggers simulated actuation + symptom check before calling `await state.stopSession()`.

#### 26. `./src/agent-pkg/agents/sreAgents.ts` and `./src/agent-pkg/index.ts` ([Create])

*   **Type / Scope**: Ring 1 Standard Agent Definitions & `PackedExports` Barrel · **Model**: `Composer 2.5 (Fast)` (Wave 3)
*   **Proposed Changes**: Define 6 child specialist agents (`telemetry_k8s_small`, `telemetry_k8s_frontier`, `change_ast_small`, `change_ast_frontier`, `ops_jira_gov_small`, `ops_jira_gov_frontier`, each `maxSteps: 4`, `stopOnResponse: false`, `sessionStop: { name: 'submit_finding', messageProperty: 'finding_json' }`, `exposeAsTool: true`, `sideB` handler `fail_closed_specialist_peer`) and 3 primary entry agents (`sre_loop_small`, `sre_loop_hybrid`, `sre_loop_frontier`), Hybrid binds the three EU specialist prompts (`vertex_mistral_small_eu`) and sets the decision provider to `vertex_gemini_pro`. `index.ts` exports lazy registries `agents`, `handlers`, `prompts`, `tools`, `models`, `hooks`, and `effects` (empty object is fine). `__meta` includes `packageId: 'standardagent-sre-governed-loop'`, `version: '0.1.0'`, `entryAgents`, and `packedAt` (ms). `package.json` `keywords` includes `standardagent`.

#### 27. `./scripts/golden-traces.json` and `./scripts/doctor-vertex.ts` ([Create])

*   **Type / Scope**: Offline Replay Fixtures & Live GCP Vertex Preflight · **Model**: `Composer 2.5 (Fast)` (Wave 3)
*   **Proposed Changes**: Populate `./scripts/golden-traces.json` with deterministic multi-turn tool-call and `decide()` fixtures for Presets A, B, and C across Small, Hybrid, and Frontier modes; implement `./scripts/doctor-vertex.ts` to check ADC, `firestore.googleapis.com`, Firestore database `(default)`, `gemini-3.1-pro-preview` at `location: 'global'`, and `mistral-small-2503` in both `us-central1` and `europe-west4` with a 9-char `tool_call_id`. Print the Model Garden enablement URL on `403` or `404`.

#### 28. `./web/index.html`, `./web/styles.css`, and `./web/app.ts` ([Create])

*   **Type / Scope**: CTO Streaming WebUI · **Model**: `Composer 2.5 (Fast)` (Wave 4)
*   **Proposed Changes**: Build a dark-mode operational console bundling to `./dist/web/app.js` via esbuild: (a) Top Control Bar with one-click Preset A/B/C buttons, Policy Pack toggle (`Level 2 Human-Gated` vs. `Level 3 Bounded Rollback`), copyable `curl` webhook inspector modal, and persistent **Red-Button Kill Switch** (`ARMED` / `TRIPPED` + generation counter + Reset button); (b) Three-Mode Live Economics & Quality Strip (`Full Small`, `Hybrid Tiered`, `Full Frontier`) rendering real-time USD cost, interactive fleet-volume slider (`100` to `10,000` alerts/day, default `2,000/day` annualized USD), latency, step counts, stacked token bar (`uncached in | cached in | visible out | hidden thinking`), and malformed-tool-call counters; and (c) Five-Stage Pipeline Board with explicit `Read-Only Reasoning Plane` vs. `Zero-LLM Deterministic Control Plane` boundary headers, competing specialist cards, Stage 4 `PgBouncer` rejection diff (`Gate 2/3: not_run_poc`), Stage 5 policy receipt + `Approve`/`Deny` buttons (`POST /api/runtime/threads/:threadId/messages`, `cluster_mutations: 0`), and collapsible DuckDB Quack SQL + raw Spec v0.2.0 WebSocket frame drawers, hydrated on connect via `GET /api/incidents/:runId/events` before upgrading `wss://.../stream?ticket=...&depth=2&includeSilent=true`.

#### 29. `./Dockerfile`, `./cloudrun-service.yaml`, `./scripts/deploy-gcp.sh`, and `./README.md` ([Create])

*   **Type / Scope**: Runtime Container, Existing-GCP Deployment & Runbook · **Model**: `Grok 4.7` (Wave 5)
*   **Proposed Changes**: Author a two-stage `node:22-bookworm-slim` `./Dockerfile` for `sre-agent-runtime` (running as non-root `node` on `:8080`). Author `./cloudrun-service.yaml` and `./scripts/deploy-gcp.sh` building & pushing both `sre-agent-runtime` and `duckdb-context-graph` (`Dockerfile.duckdb`) to Artifact Registry (`artifactregistry.googleapis.com` is already enabled in `propane-galaxy-498403-n8`), provisioning dedicated `sre-demo-vertex-sa` with **only** `roles/aiplatform.user` + `roles/datastore.user`, and deploy the 2-container Cloud Run service in `us-west1` (`dependsOn`, TCP startup probe on `:9494`, Container A `1` CPU / `1Gi`, Container B `1` CPU / `1Gi`, `--min-instances=0 --max-instances=1 --no-cpu-throttling --cpu-boost`). `deploy-gcp.sh` enables `firestore.googleapis.com` and creates database `(default)` when missing. Do not apply any GKE manifest. `README.md` documents Compose, mock mode, live Vertex, and a commented ClickHouse DDL sketch.

#### 30. `./tests/ring1-isolation.test.ts`, `./tests/context-graph.test.ts`, `./tests/mistral-wire-normalizer.test.ts`, `./tests/control-plane-stages.test.ts`, and `./tests/e2e-presets.test.ts` ([Create])

*   **Type / Scope**: Tests · ownership: `context-graph.test.ts` Composer 2.5 Fast (`composer-2.5-fast`, Wave 2A); `control-plane-stages.test.ts` Grok 4.7 (`grok-4.7-xhigh-fast`, Wave 2B); `mistral-wire-normalizer.test.ts` Grok 4.7 (Wave 2C); `ring1-isolation.test.ts` Composer 2.5 Fast (Wave 3); `e2e-presets.test.ts` Composer 2.5 Fast (Wave 4). Wave 5 audit is `cursor-grok-4.6-high-fast`.
*   **Proposed Changes**:
    *   `ring1-isolation.test.ts`: AST/import scan asserting zero files under `src/agent-pkg/` import `duckdb`, `node:sqlite`, `ws`, `src/runtime/`, or `src/control-plane/`, and validating `PackedExports` lazy loaders.
    *   `context-graph.test.ts`: Connects to the isolated `duckdb-context-graph` Docker container (`quack:localhost:9494`), asserts two-commit `orbit.gl_definition` diff (`MAX_POOL_SIZE` `40` on `sha_417` vs. `80` on `sha_418`), 100% cross-schema natural-key integrity, cycle termination on cyclic `WITH RECURSIVE` test edges, server-enforced `-readonly` write rejection, and confirms `~/.orbit/graph.duckdb` `mtime` is untouched.
    *   `mistral-wire-normalizer.test.ts`: UUID ↔ 9-char Base62 `toolCallId`, role coalesce, `@version` strip, Full Small failover `us-central1` → `europe-west4`, Hybrid specialist primary `europe-west4`, `thoughtSignature` replay, `thoughtsTokenCount` priced at `$12` / 1M, and a second HTTP `429` selecting recorded replay.
    *   `control-plane-stages.test.ts`: Stage 4 rejects `scale_out(6)` on `sha_418` (`520 > 200`) and passes `rollback_stateless_deploy` (`160 <= 200`). Stage 5 `require_human` for each of `modify_stateful_db_config`, `modify_iam_policy`, `delete_storage`, `modify_network_acl` under both packs. `proposalHash` mismatch does not actuate. `COST_CEILING_BREACHED` trips at 15 calls or 55,001 tokens. `max_side_steps` becomes `HANDOFF_FAILED`. `sanitize_untrusted_strings` wraps a fixture that contains an instruction-shaped string. `credentialGuard` refuses `KUBECONFIG` and any `~/.orbit/graph.duckdb` path. Kill-switch generation survives a new store instance.
    *   `e2e-presets.test.ts`: Boots `httpWsServer` (`MOCK_VERTEX=1`) against the `duckdb-context-graph` Quack container, fires `POST /api/webhooks/incidents` for Presets A, B, and C across `small`, `hybrid`, and `frontier` modes, exchanges WebSocket tickets, verifies `depth=2` frame ordering + reconnect hydration, trips the Red Button mid-flight and post-park, and asserts `cluster_mutations === 0` across every run.

### Verification Plan

*   **Compilation & Type Safety**: `cd sre-standard-agent-demo && npm run typecheck && npm run build` (must exit `0` with zero TypeScript errors across Node and WebUI targets).
*   **Containerized DuckDB 2.0 Graph & Host Isolation Check**: `cd sre-standard-agent-demo && npm run build:duckdb && docker compose up -d duckdb-context-graph && node --test tests/context-graph.test.ts` (must verify `quack:localhost:9494` read-only queries, cross-schema natural-key integrity, and confirm `~/.orbit/graph.duckdb` was never opened or modified).
*   **Torbit code-graph audit**: `index` and `run_sql` both pass `db: "/Users/swami/Documents/Shipyard/sre-standard-agent-demo/.cache/torbit-code.duckdb"` and `path: "/Users/swami/Documents/Shipyard"`. Confirm `~/.orbit/graph.duckdb` mtime is unchanged. Confirm Ring 1 import rows stay inside `@standardagents/spec`, `zod`, and `../../contracts/*`, using the `CALLS` / `IMPORTS` join rules above (no `Interface` `CALLS` assertion).
*   **Automated Test Suite**: `cd sre-standard-agent-demo && npm test` (`node --test` across all 5 test files; target `>= 90%` branch coverage on `src/control-plane/` policy, Gate 1, and Red-Button state transitions).
*   **Parent Workspace Non-Interference Check**: `git status --short` from `/Users/swami/Documents/Shipyard/` must show zero modified or deleted files outside `sre-standard-agent-demo/`.
*   **Live Vertex AI Preflight & Browser E2E**:
    1.  Run `npm run doctor:vertex` against `propane-galaxy-498403-n8`: ADC, Firestore `(default)`, `mistral-small-2503` in both regions, and `gemini-3.1-pro-preview` at `location: 'global'`.
    2.  Start `docker compose up`, open the CTO WebUI in Cursor's `cursor-ide-browser` (this repo has no Reticle session), execute Presets A, B, and C across Small, Hybrid, and Frontier modes, and assert visible Stage 4 `scale_out` rejection, Stage 5 `forever_human` block, Red-Button `KILL_SWITCH_TRIPPED` TOCTOU protection, live itemized token/USD telemetry, and `cluster_mutations: 0`.

--------------------------------------------------------------------------------

<!-- Provenance: Indicates initial structural drafting via EGM. -->

*Drafted with EGM*

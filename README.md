# sre-standard-agent-demo

Governed SRE loop on Standard Agent Specification v0.2.0. One Cloud Run service in `us-west1` (project `propane-galaxy-498403-n8`) runs two containers. Local Compose mirrors the same pair. The demo does not deploy to GKE, does not run `clickhouse-server`, and does not open `~/.orbit/graph.duckdb`.

Node `>=22.18`. On this machine:

```bash
export PATH="/opt/homebrew/opt/node@22/bin:$PATH"
```

## Architecture rings

```text
Browser WebUI
    |  HTTP + WebSocket ticket
    v
Container A  sre-agent-runtime :8080
    Ring 2  src/runtime/          step loop, Vertex, thread API
    Ring 1  src/agent-pkg/        portable spec package (no DuckDB, no sqlite)
    Ring 3  src/control-plane/    Gate 1, policy, kill switch, simulated actuation
    |  Quack HTTP
    v
Container B  duckdb-context-graph :9494
    baked read-only context_graph.duckdb (orbit.* + ops.*)
    |
    v
Vertex AI (keyless ADC) + Firestore Native (default) for durable state
```

Ring 1 calls Ring 2/3 only through `CONTROL_PLANE_BASE_URL`. `cluster_mutations` stays `0`. Actuation is simulated.

| Place | Quack URL | State driver |
| :--- | :--- | :--- |
| Cloud Run (shared netns) | `http://127.0.0.1:9494` | `firestore` |
| Compose | `http://duckdb-context-graph:9494` | `sqlite` (`./data/runtime_state.sqlite`) |

Images: `us-west1-docker.pkg.dev/propane-galaxy-498403-n8/stackgen-web/`.

Runtime service account `sre-demo-vertex-sa` gets only `roles/aiplatform.user` and `roles/datastore.user`.

## Local Compose

```bash
docker compose up --build
```

- WebUI: `http://127.0.0.1:18080` (loopback only)
- Quack: `http://127.0.0.1:9494` (loopback only; token `sre-demo-quack-token`)
- `sre-agent-runtime` starts after `duckdb-context-graph` is healthy
- sqlite volume: `./data` → `/app/data` (uid `1000`, the image `node` user). If sqlite fails with `EACCES`, `mkdir -p data && chmod 777 data`

Compose sets `MOCK_VERTEX=1` unless you override it. The bearer for `POST` routes is random per process. `GET /api/demo/config` returns it.

## Public demo (primary)

Live Cloud Run in `us-west1`, images tagged `wave5b-quackfix`, Ready revision with live Vertex (no `MOCK_VERTEX`).

- **URL:** https://sre-standard-agent-demo-mnlkfkdb2q-uw.a.run.app/
- **Invoker:** `allUsers` → `roles/run.invoker` (intentional public PoC). `GET /api/demo/config` exposes the demo bearer; treat Vertex spend as open.
- **Still private:** Quack `:9494` is not on Cloud Run ingress; runtime SA stays `aiplatform.user` + `datastore.user` only; `cluster_mutations` stays `0`.

Health: `curl -sf https://sre-standard-agent-demo-mnlkfkdb2q-uw.a.run.app/healthz/ready`

## Interim VM host (`cursor-headless-au`) — KEEP as private fallback

Cloud Run is the public primary. GCE `cursor-headless-au` (`australia-southeast1-a`) stays as an **IAP/loopback fallback** (not torn down). Tree: `/opt/sre-standard-agent-demo`. Compose binds `127.0.0.1:18080` + `127.0.0.1:9494` only. Design note: `docs/designs/vm-host-cursor-headless-au.md`.

```bash
# From laptop — IAP tunnel (no public :18080 firewall):
gcloud compute start-iap-tunnel cursor-headless-au 18080 \
  --local-host-port=localhost:18080 \
  --zone=australia-southeast1-a \
  --project=propane-galaxy-498403-n8
# Browser: http://127.0.0.1:18080/
```

On the VM: `cd /opt/sre-standard-agent-demo && MOCK_VERTEX=0 docker compose up -d`. Health gate: `curl -sf http://127.0.0.1:18080/healthz/ready` → `ready` + `graph` + `control_plane` all true.

## MOCK_VERTEX=1

Recorded replies come from `scripts/golden-traces.json`. No ADC and no Model Garden call.

```bash
MOCK_VERTEX=1 npm test
MOCK_VERTEX=0 docker compose up --build   # compose env substitution; 0 uses live Vertex
```

`MOCK_VERTEX=0` still falls back to the golden file after a second regional `429`.

## Live Vertex and doctor:vertex

Not required for the packaging gate. Needs Application Default Credentials and Model Garden access in `propane-galaxy-498403-n8`.

```bash
gcloud auth application-default login
gcloud config set project propane-galaxy-498403-n8
npm run doctor:vertex
```

`doctor:vertex` checks ADC, `firestore.googleapis.com`, Firestore database `(default)`, `gemini-3.1-pro-preview` at `location: global`, and `mistral-small-2503` in `us-central1` and `europe-west4`. A `403` or `404` prints the Model Garden enablement URL and fails the preflight.

Then run Compose with `MOCK_VERTEX=0`, or deploy Cloud Run without that variable (the service YAML does not set it).

## Cloud Run

`npm run deploy:cloudrun` is a dry-run. It prints the commands and does not build, push, or change GCP.

```bash
npm run deploy:cloudrun
DEPLOY_LIVE=1 npm run deploy:cloudrun
```

`DEPLOY_LIVE=1` does all of the following, idempotently:

1. Build both images for `linux/amd64` and push to `us-west1-docker.pkg.dev/propane-galaxy-498403-n8/stackgen-web/` (`IMAGE_TAG` defaults to `wave5b-quackfix`).
2. Create `sre-demo-vertex-sa` if it is missing.
3. Bind only `roles/aiplatform.user` and `roles/datastore.user`. Exit if that account has any other project role.
4. Enable `firestore.googleapis.com`. Create Firestore Native database `(default)` in `us-west1` only when it is missing. An existing `(default)` database is left where it is.
5. `gcloud run services replace cloudrun-service.yaml` in `us-west1`.

Revision flags live on the template annotations: `--min-instances=0 --max-instances=1 --no-cpu-throttling --cpu-boost`, plus gen2 and `dependsOn` so `sre-agent-runtime` waits for the sidecar TCP probe on `:9494`.

Container sizes: each container `1` CPU / `1Gi`. Ingress is container A on `:8080`. Public PoC already has `allUsers` → `roles/run.invoker`. Re-apply if a replace drops it:

```bash
gcloud run services add-iam-policy-binding sre-standard-agent-demo \
  --project=propane-galaxy-498403-n8 \
  --region=us-west1 \
  --member=allUsers \
  --role=roles/run.invoker
```

The sidecar listens on `0.0.0.0:9494` because `docker/duckdb/init.sql` bakes that bind (Compose needs it). Inside the Cloud Run pod the runtime still dials `127.0.0.1:9494`. Cloud Run does not publish port `9494`.

## Kill switch

`POST /api/control-plane/red-button` with `{"action":"trip","actor":"cto","reason":"stop"}` increments `red_button_generation`, stores `TRIPPED`, aborts in-flight Vertex fetches, and appends `control_red_button`. Omit `action` and the route trips. `{"action":"reset",...}` clears it.

On Cloud Run the generation lives in Firestore, so a scale-to-zero recycle still returns the parked approval. Approve after a trip re-reads generation inside `runAtomicActuationCheck()` and returns `KILL_SWITCH_TRIPPED` with `cluster_mutations: 0`. A `proposal_hash` mismatch does not actuate.

```bash
TOKEN=$(curl -s http://127.0.0.1:8080/api/demo/config | node -e "let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>process.stdout.write(JSON.parse(s).token))")
curl -s -X POST http://127.0.0.1:8080/api/control-plane/red-button \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"action":"trip","actor":"cto","reason":"demo"}'
```

`GET /api/control-plane/red-button` needs no bearer. `POST` does.

## ClickHouse DDL sketch

Not deployed. There is no `clickhouse-server` in Compose or Cloud Run. A later repository could map `ops.*` onto MergeTree after one DuckDB file is too small. Sketch only:

```sql
-- NOT APPLIED. No ClickHouse service is installed by this demo.
-- CREATE DATABASE IF NOT EXISTS ops;
--
-- CREATE TABLE ops.graph_nodes (
--   node_id String,
--   node_kind LowCardinality(String),
--   natural_key String,
--   attributes_json String,
--   updated_at DateTime64(3)
-- ) ENGINE = ReplacingMergeTree(updated_at)
-- ORDER BY (node_kind, node_id);
--
-- CREATE TABLE ops.graph_edges (
--   edge_id String,
--   source_node_id String,
--   edge_kind LowCardinality(String),
--   target_node_id String,
--   weight Float64
-- ) ENGINE = MergeTree
-- ORDER BY (source_node_id, edge_kind, target_node_id);
--
-- CREATE TABLE ops.otel_traces (
--   timestamp DateTime64(3),
--   trace_id String,
--   span_id String,
--   service_name LowCardinality(String),
--   span_name LowCardinality(String),
--   duration_ms Float64,
--   status_code LowCardinality(String),
--   http_status_code Nullable(Int32),
--   deployment_sha String
-- ) ENGINE = MergeTree
-- PARTITION BY toYYYYMM(timestamp)
-- ORDER BY (service_name, timestamp, trace_id);
--
-- CREATE TABLE ops.otel_logs (
--   timestamp DateTime64(3),
--   trace_id String,
--   service_name LowCardinality(String),
--   severity_text LowCardinality(String),
--   body String,
--   deployment_sha String
-- ) ENGINE = MergeTree
-- PARTITION BY toYYYYMM(timestamp)
-- ORDER BY (service_name, timestamp);
--
-- CREATE TABLE ops.otel_metrics (
--   timestamp DateTime64(3),
--   service_name LowCardinality(String),
--   metric_name LowCardinality(String),
--   metric_value Float64,
--   unit LowCardinality(String)
-- ) ENGINE = MergeTree
-- PARTITION BY toYYYYMM(timestamp)
-- ORDER BY (service_name, metric_name, timestamp);
--
-- CREATE TABLE ops.ci_pipeline_logs (
--   pipeline_node_id String,
--   job_name LowCardinality(String),
--   step_order Int32,
--   exit_code Int32,
--   log_excerpt String
-- ) ENGINE = MergeTree
-- ORDER BY (pipeline_node_id, job_name, step_order);
```

## Tests

```bash
npm run typecheck
npm test
npm run build:web
```

`npm test` is hermetic (`MOCK_VERTEX=1` inside the e2e file). It does not need a live Vertex project.

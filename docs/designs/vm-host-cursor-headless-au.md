# Placement delta — Compose on `cursor-headless-au` (interim)

**Status:** KEEP as private IAP fallback (EGM 2026-11-11). Do not tear down.  
**Public primary:** Cloud Run `us-west1` (`wave5b-quackfix`, `allUsers` invoker) — https://sre-standard-agent-demo-mnlkfkdb2q-uw.a.run.app/  
**Interim host:** GCE `cursor-headless-au` (`australia-southeast1-a`, `e2-standard-8`), loopback only.

## Why this VM

| Candidate | Status | Decision |
| :--- | :--- | :--- |
| `cursor-headless-au` | RUNNING, Docker+Compose, 170G free, not a GKE node | **Selected** |
| GKE `stackgen-web` nodes | RUNNING | **Rejected** — design forbids new GKE workload |
| `coolify-gcp-replica`, `openmemory-uswest`, `gentle-space-web`, `kite-host` | TERMINATED | Rejected |

## EGM gates applied

1. Quack **not** published on host (`docker-compose.vm.yml` sets `duckdb-context-graph.ports` to `!override []`).
2. Runtime listens on **`127.0.0.1:18080`** inside the VM (8080 occupied). Operators tunnel that port to laptop **`127.0.0.1:18081`** so local Compose can keep `18080`.
3. `MOCK_VERTEX=0` after Model Garden `mistral-small-2503` + local `doctor:vertex` PASS (Compose default remains `1` until `.env` overrides).
4. Sqlite state under `/opt/sre-standard-agent-demo/data` (durable host dir).
5. Cloud Run images/YAML retained for later.

## Operator

```bash
# On laptop — after provision:
gcloud compute start-iap-tunnel cursor-headless-au 18080 \
  --local-host-port=localhost:18081 \
  --zone=australia-southeast1-a \
  --project=propane-galaxy-498403-n8
# Browser: http://127.0.0.1:18081/
```

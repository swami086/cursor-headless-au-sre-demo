# Drift report

Torbit index `sre-standard-agent-demo/.cache/torbit-code.duckdb` at `bf9f24f113ffe99f1c90cb2b49096f3d9525e30e` (working tree). Compared each file in `docs/designs/` to the sources after the 2026-11-12 close. Only remaining mismatches are listed.

## declarative-context-graph-and-canvas.md

No drift detected

Closed in this pass: `McpClientBridge.invoke` starts `@modelcontextprotocol/sdk` stdio with the allowlisted env; `ingestion-worker` hashes scenario, allowlist, packed, and `infra/*.tf` bytes, reads `CARTOGRAPHY_JSONL` when set, and passes open-saga pins into `publishParquetGeneration`; `httpWsServer` writes `runs.generation_id` before the run row is appended; `live-connectors` runs one-shot Cartography, then `cypher-shell` `apoc.export.json.all` into the Neo4j import volume mounted read-only on `ingestion-worker` (`user: 1000:1000`); the canvas slices a cached hop-8 stored path, dims farther nodes, starts container compounds collapsed, lists hops, filters kinds, and pulses `cited_node_ids` plus candidate `target_node_id` for 800 ms; boot placeholder text is gone; `docker-compose.vm.yml` clears host port `9494` and the laptop IAP tunnel is `127.0.0.1:18081`.

Live `docker compose up` and the Preset D browser check in the verification plan were not run.

## sre-standard-agent-demo.md

The status line marks Compose topology, the snapshot hub, packed specialists, and the post-Stage-5 saga as superseded by `declarative-context-graph-and-canvas.md`. The body still describes the original two-container PoC and the five-stage loop. That body is the historical spec, not the code contract.

## vm-host-cursor-headless-au.md

No drift detected

## consolidated_review_report.md

No drift detected

## goldfish_review_report.md

No drift detected

## zoom_out_report.md

No drift detected

## comprehension_report.md

No drift detected

## critic_report.md

No drift detected

## intermediate_zoom_out_report.md

No drift detected

## implementation_readiness_report.md

No drift detected

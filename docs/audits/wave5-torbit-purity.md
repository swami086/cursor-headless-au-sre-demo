# Wave 5A — Independent Torbit Graph Audit

**Auditor:** Grok 4.6 (`cursor-grok-4.6-high-fast`)  
**Date:** 2026-11-11  
**Repo:** `swami086/Shipyard` @ `a6232f5af452d70e254e5095d4cfd0fdacebc62b` (`main`)  
**Torbit DB (read-only):** `/Users/swami/Documents/Shipyard/sre-standard-agent-demo/.cache/torbit-code.duckdb`  
**Index:** `_orbit_manifest.status = indexed`, `last_indexed_at = 2026-11-11T07:18:20.364311`, 58 files under `sre-standard-agent-demo/%`, 7 under `src/agent-pkg/%`.  
**Host `~/.orbit/graph.duckdb`:** never opened for write; Torbit `index` not called.

## Verdict

| Gate | Result |
| :--- | :--- |
| **A** Ring 1 import purity | **PASS** |
| **B** Cross-ring call graph / wiring | **FAIL** |
| **C** Host isolation smoke | **PASS** |
| **D** Typecheck + tests | **PASS** |

**Wave 5B Cloud Run deploy: NO-GO.** Dockerfile packaging may start only after the production `ControlPlanePort` facade and `TelemetrySinkPort` bind are in `src/` (today they exist only in `tests/e2e-presets.test.ts`). Tests stay green because e2e injects the facade that `src/server.ts` never constructs.

---

## A) Ring 1 Import Purity — PASS

### SQL

```sql
SELECT DISTINCT import_path
FROM gl_imported_symbol
WHERE file_path LIKE 'sre-standard-agent-demo/src/agent-pkg/%'
ORDER BY import_path;

SELECT file_path, import_path, identifier_name, start_line
FROM gl_imported_symbol
WHERE file_path LIKE 'sre-standard-agent-demo/src/agent-pkg/%'
ORDER BY file_path, start_line;

SELECT COUNT(*) AS forbidden_hits
FROM gl_imported_symbol
WHERE file_path LIKE 'sre-standard-agent-demo/src/agent-pkg/%'
  AND (
    import_path ILIKE '%duckdb%'
    OR import_path ILIKE '%@duckdb%'
    OR import_path ILIKE '%node:sqlite%'
    OR import_path ILIKE '%@google/genai%'
    OR regexp_matches(import_path, '(^|/)ws($|/)')
    OR import_path LIKE '%/runtime/%'
    OR import_path LIKE '%/control-plane/%'
    OR import_path LIKE '%/graph/%'
  );

SELECT file_path, import_path, identifier_name, start_line
FROM gl_imported_symbol
WHERE file_path LIKE 'sre-standard-agent-demo/src/agent-pkg/%'
  AND NOT (
    import_path = '@standardagents/spec'
    OR import_path = 'zod'
    OR import_path LIKE '../../contracts/%'
  );

SELECT COUNT(*) AS agent_pkg_imports_edges
FROM gl_edge e
JOIN gl_file f ON e.source_id = f.id AND e.source_kind = 'File'
WHERE e.relationship_kind = 'IMPORTS'
  AND f.path LIKE 'sre-standard-agent-demo/src/agent-pkg/%';
```

### Counts

| Metric | Value |
| :--- | ---: |
| `src/agent-pkg/` files indexed | 7 |
| `gl_imported_symbol` rows | 29 |
| `IMPORTS` edges (File → ImportedSymbol) | 29 |
| Distinct `import_path` | 4 |
| Forbidden-pattern hits | **0** |
| Allowlist violations | **0** |

Distinct paths (all allowed):

- `@standardagents/spec`
- `zod`
- `../../contracts/providers.ts`
- `../../contracts/schemas.ts`

Zero hits for `duckdb`, `node:sqlite`, `ws`, `runtime`, `control-plane`, `@google/genai`, `@duckdb`. Ring 1 talks to Ring 2/3 only via `fetch` + `state.instanceEnv('CONTROL_PLANE_BASE_URL')`.

---

## B) Cross-Ring Call Graph — FAIL

Design rule applied: **no Interface `CALLS` assertion**. Proof uses concrete `gl_definition` rows plus grep. Torbit `CALLS` onto port method names is empty (coverage gap, documented below — not faked as PASS).

### SQL

```sql
SELECT id, name, definition_type, file_path, start_line
FROM gl_definition
WHERE file_path LIKE 'sre-standard-agent-demo/src/%'
  AND name IN (
    'query_otel_error_spans','query_service_metrics_and_k8s',
    'query_recent_deployments_and_prs','query_ci_pipeline_run',
    'diff_orbit_symbol_across_commits','query_service_constraints_and_jira',
    'read_operational_runbook','getSnapshotMetadata',
    'validateCandidatesGate1','evaluatePolicyStage5',
    'getRedButtonState','tripRedButton','resetRedButton',
    'runAtomicActuationCheck','recordLlmCall','emitIncidentEvent'
  )
ORDER BY file_path, start_line;

-- Definition → Definition CALLS onto those names: 0 rows
-- Definition → ImportedSymbol CALLS onto those identifier_names: 0 rows

SELECT COUNT(*) AS demo_calls FROM gl_edge e
JOIN gl_definition src ON e.source_id = src.id AND e.source_kind = 'Definition'
WHERE e.relationship_kind = 'CALLS'
  AND src.file_path LIKE 'sre-standard-agent-demo/%';
-- demo_calls = 513  (intra-file helpers; not port methods)
```

### Torbit coverage gap (honest)

| Fact | Count |
| :--- | ---: |
| Graph-wide `CALLS` edges | 685 |
| Demo-sourced `CALLS` | 513 |
| `CALLS` target_kind=`Definition` | 557 |
| `CALLS` target_kind=`ImportedSymbol` | 128 |
| `CALLS` onto the 16 port method names | **0** |

Tree-sitter does not emit `CALLS` onto TypeScript `Interface` members. Receivers typed as `ReadOnlyContextGraphPort` / `ControlPlanePort` / `TelemetrySinkPort` (`graph.foo()`, `control.foo()`, `this.sink.foo()`) also produce no edge to the implementing `Method`. HTTP string dispatch (`graph[name].call(...)`, `fetch(.../query/${method})`) is invisible to `CALLS`. Intra-file helper `CALLS` (e.g. `gate1Validator.validateOne` → `finish`) do index.

**Do not treat empty `CALLS` as proof methods are unwired.** Grep + concrete defs below.

### B.1 `ReadOnlyContextGraphPort` — impl PASS, production callers mixed

Concrete impl: `DuckDBQuackGraphRepository` (`src/graph/duckdbQuackGraphRepository.ts`) — all 8 methods indexed as `Method`.

| Method | Torbit Method def | Ring 1 caller | Ring 2 caller | Ring 3 caller |
| :--- | :--- | :--- | :--- | :--- |
| `query_otel_error_spans` | L151 | HTTP tool `domainGraphTools.ts` | `GRAPH_METHODS` dispatch in `httpWsServer.ts` | tests / unused by Gate 1 |
| `query_service_metrics_and_k8s` | L189 | HTTP tool | dispatch | `Gate1Validator.validateOne` |
| `query_recent_deployments_and_prs` | L236 | HTTP tool | dispatch | `Gate1Validator.validateOne` |
| `query_ci_pipeline_run` | L285 | HTTP tool | dispatch | tests (`context-graph.test.ts`) |
| `diff_orbit_symbol_across_commits` | L313 | HTTP tool | dispatch | `Gate1Validator.validateOne` |
| `query_service_constraints_and_jira` | L340 | HTTP tool | dispatch | `Gate1Validator.validateOne` |
| `read_operational_runbook` | L388 | HTTP tool | dispatch | unused by Gate 1 (specialist tool) |
| `getSnapshotMetadata` | L414 | **none** | **not in `GRAPH_METHODS`** | `Gate1Validator.validateAll` |

`src/server.ts` `openGraph()` constructs `DuckDBQuackGraphRepository` when `CONTEXT_GRAPH_QUACK_URL` / `QUACK_URL` is set. Ring 1 never imports the repository (purity PASS).

`getSnapshotMetadata` is Gate-1-only by design. It is dead in **production** until `ControlPlanePort.validateCandidatesGate1` is composed (B.2). Not a separate missing impl.

### B.2 `ControlPlanePort` — production UNWIRED (FAIL)

Torbit has **no** `Method` named `validateCandidatesGate1` or `evaluatePolicyStage5` under `src/`. Those names exist on the interface (`ports.ts` L222–225) and as an object-literal facade **only** in `tests/e2e-presets.test.ts` L76–96.

Concrete Ring 3 pieces (wrong names / not composed):

| Port method | Concrete def | Where bound in `src/` |
| :--- | :--- | :--- |
| `validateCandidatesGate1` | `Gate1Validator.validateAll` (`gate1Validator.ts` L152) | **nowhere** |
| `evaluatePolicyStage5` | `evaluatePolicy` / `PolicyEngine.evaluate` (`policyEngine.ts` L76 / L196) | **nowhere** |
| `getRedButtonState` | `SqliteRuntimeStateStore` L318 + `FirestoreRuntimeStateStore` L749 | store only; not exported as `ControlPlanePort` |
| `tripRedButton` | store L310 / L741 | same |
| `resetRedButton` | store L314 / L745 | same |
| `runAtomicActuationCheck` | store L484 / L932 | same; also `SimulatedEffectRunner` |

`src/control-plane/index.ts` re-exports modules. It does **not** export `controlPlane` or `default`.

`src/server.ts` L87–88:

```ts
const controlPlane = asControlPlane(
  controlModule?.['controlPlane'] ?? controlModule?.['default'] ?? store,
);
```

`asControlPlane` requires `validateCandidatesGate1` and `evaluatePolicyStage5`. `RuntimeStateStore` has neither → returns `undefined` → `deps.controlPlane` unset → `requireControlPlane()` throws **503 `control_plane_unavailable`** on:

- `GET/POST /api/control-plane/red-button`
- `POST /api/control-plane/validate-gate1`
- `POST /api/control-plane/evaluate-policy`
- `POST /api/control-plane/actuate`

Ring 1 `sreHandlers.ts` **does** call those HTTP paths (`controlPlanePost` / `controlPlaneGet`, L198–247). Callers exist; the production callee object does not.

e2e stays green because `tests/e2e-presets.test.ts` `controlPlane(graph, store)` is the missing facade and is passed into `createHttpWsServer`.

### B.3 `TelemetrySinkPort` — production UNWIRED (FAIL)

No class `implements TelemetrySinkPort`. Torbit has **no** `recordLlmCall` / `emitIncidentEvent` defs under `src/`.

| Side | What exists |
| :--- | :--- |
| Caller | `TelemetryCollector.ingestTick` (`telemetryCollector.ts` L241–249) calls `this.sink.recordLlmCall` / `emitIncidentEvent` when sink is set |
| Adapter | `src/server.ts` `sinkFrom(store)` looks for `store.recordLlmCall` **or** `store.emitIncidentEvent` |
| Store | `RuntimeStateStore.appendIncidentEvent` only (Torbit Method L423 + L854) |

`sinkFrom(store)` returns `undefined`. In-memory `TelemetryCollector` rollup still works; SQLite/Firestore persistence of ticks/events via the port does not. `httpWsServer` keeps a process-local `events` Map (not the port).

---

## Unwired / dead list

| ID | Severity | Item | Evidence |
| :--- | :--- | :--- | :--- |
| U1 | **HIGH** | Production `ControlPlanePort` never constructed | `asControlPlane(store)` fails duck-type; facade lives only in e2e test. Live Gate 1 / policy / Red Button / actuate → 503. |
| U2 | **HIGH** | `TelemetrySinkPort` not bound to `RuntimeStateStore` | Method-name mismatch `recordLlmCall`/`emitIncidentEvent` vs `appendIncidentEvent`. |
| U3 | **MEDIUM** | `getSnapshotMetadata` not on `GRAPH_METHODS` HTTP allowlist | Fine if Gate 1 owns it; dead until U1 is fixed. |
| U4 | **LOW** | `query_otel_error_spans`, `query_ci_pipeline_run`, `read_operational_runbook` unused by Gate 1 | Specialist HTTP tools + Ring 2 dispatch + graph tests. Not dead. |
| U5 | **INFO** | Torbit `CALLS` cannot prove TS port wiring | 0 edges to port method names. Grep required. Not a product defect. |

No trivial in-audit fix applied (independent auditor; wiring is Wave 5B).

### Wave 5B fix sketch (do not implement here)

1. Promote `tests/e2e-presets.test.ts` `controlPlane()` (L76–96) into `src/control-plane/` and export it from `index.ts` as `controlPlane` (or a factory `createControlPlane({ graph, store })`) so `server.ts` `controlModule?.['controlPlane']` resolves.
2. Implement `TelemetrySinkPort` on the store (alias `emitIncidentEvent` → `appendIncidentEvent`; add `recordLlmCall` persist or documented no-op).
3. Then Dockerfile + Cloud Run.

---

## C) Host isolation smoke — PASS

| Probe | Value |
| :--- | :--- |
| Path | `/Users/swami/.orbit/graph.duckdb` |
| Before (session start) | `mtime=Nov 11 15:22:21 2026` `epoch=1794370941` at `2026-11-11T07:20:01Z` |
| After (post SQL + typecheck + test) | `mtime=Nov 11 15:22:21 2026` `epoch=1794370941` at `2026-11-11T07:21:50Z` |
| Delta | **0** |

All Torbit calls used `db: "/Users/swami/Documents/Shipyard/sre-standard-agent-demo/.cache/torbit-code.duckdb"`. `index` was not invoked.

---

## D) Gate re-check — PASS

```
export PATH="/opt/homebrew/opt/node@22/bin:$PATH"
node -v          # v22.23.2
npm run typecheck  # tsc -p tsconfig.json --noEmit → exit 0
npm test           # 51 tests, 0 fail, duration_ms 856.8
```

Hermetic e2e does **not** exercise `src/server.ts` composition. Green tests ≠ production control-plane wiring.

Note (not a D fail): `package.json` `typecheck` does not run `tsc -p web/tsconfig.json` (design Verification Plan mentions both). Packet D asked for `npm run typecheck` as defined — that script is green.

---

## Go / no-go for Wave 5B

**NO-GO for Cloud Run deploy.**

A, C, D are clean. B is a production composition hole: Ring 1 HTTP callers and Ring 3 implementations exist, but `src/server.ts` never joins them into `ControlPlanePort` / `TelemetrySinkPort`. Shipping that image would serve `/healthz` and graph queries (if Quack URL is set) while every Stage 4/5 control-plane route returns 503.

Wave 5B may write Dockerfile / Cloud Run manifests **after** U1+U2 are in `src/` and this audit's D gate is re-run. Do not treat e2e-only wiring as deploy-ready.

---

## Parent remediaiton (post-5A) — U1+U2 closed

| Item | Fix |
| :--- | :--- |
| U1 | `src/control-plane/controlPlaneFacade.ts` → `createControlPlane({ graph, store })`; exported from `index.ts`. `src/server.ts` composes when graph + store present. |
| U2 | `src/control-plane/telemetrySinkAdapter.ts` → `createTelemetrySink(store)` maps `emitIncidentEvent`/`recordLlmCall` → `appendIncidentEvent` (ticks as `telemetry_llm_call`). |
| e2e | Uses production `createControlPlane` (no local facade). |
| Re-check D | `npm run typecheck` 0; `npm test` **51/51** (2026-11-11 parent). |

**Conditional GO for Wave 5B packaging** (Dockerfile / Cloud Run / README). Live `doctor:vertex` + actual `gcloud run deploy` remain operator-gated.

# Consolidated Goldfish Review Report (Stages 5–9)

* **Target Document:** [`sre-standard-agent-demo/docs/designs/declarative-context-graph-and-canvas.md`](./declarative-context-graph-and-canvas.md)
* **Semantic Split (post-apply):** `FeatureRange: Lines 1–305` · `DetailedRange: Lines 306–573`
* **Semantic Split (at review):** `FeatureRange: Lines 1–294` · `DetailedRange: Lines 295–468`
* **Torbit Code Graph Index:** `sre-standard-agent-demo/.cache/torbit-code.duckdb` (`952` files, `3,534` definitions, `423` imports, `7,094` relationships at `bf9f24f`)
* **Status:** Closed — Stage 9 review concluded 2026-11-12. `C-B1`–`C-B7`, `C-M1`–`C-M6`, and `C-N1`–`C-N4` are applied in [`declarative-context-graph-and-canvas.md`](./declarative-context-graph-and-canvas.md) (573 lines) and [`../../design_draft.md`](../../design_draft.md). The Stage 9 re-audit was not taken. Line bounds below are the post-apply locations. The finding table keeps the line numbers from the 468-line file that was reviewed.

---

## Stage & Reviewer Execution Matrix

| Stage | Subflow | Reviewers Executed (Grok 4.7) | Scope | Stage Report Artifact |
| :--- | :--- | :--- | :--- | :--- |
| **Stage 5** | Initial Zoom Out | `[Stage 5 Initial Zoom Out](5db2b3b5-a867-4fef-b48c-f8b7dcbfcfbd)` (`egm-zoom-out`) | `1..468` | [`zoom_out_report.md`](./zoom_out_report.md) |
| **Stage 6** | Comprehension Test | `[Stage 6 Comprehension Test](903abfdb-9bc8-48b8-ae87-5b20686f680b)` (`egm-comprehension`) | `1..294`, `295..468` | [`comprehension_report.md`](./comprehension_report.md) |
| **Stage 7** | Critic Review | `[Stage 7 Critic Design](58105343-0438-4a9f-8dc4-dcb84d0ac6a0)`, `[Stage 7 Critic Structural](20ddb669-001b-428c-b661-2a7e31cf21b7)`, `[Stage 7 Critic Style](5b83a091-a520-48b3-865d-6d3ecb690501)` | `1..294` | [`critic_report.md`](./critic_report.md) |
| **Stage 8** | Intermediate Zoom Out | `[Stage 8 Intermed Zoom Out](3e13a1fa-2eb2-4787-8180-4266c7c17247)` (`egm-zoom-out`) | `1..468` | [`intermediate_zoom_out_report.md`](./intermediate_zoom_out_report.md) |
| **Stage 9** | Implementation Readiness | `[Stage 9 Readiness](cbf3c739-a1f1-4364-8c86-ef1c7a1f6bea)`, `[Stage 9 Codebase Details](a1497c52-b9b3-4970-b6d7-a09738650015)`, `[Stage 9 Style DetailedRange](0bee8bd0-48bf-4f3d-8210-7c3c5e3a8b76)` | `295..468` | [`implementation_readiness_report.md`](./implementation_readiness_report.md) |

---

## Consolidated Action Items by Priority

### 🔴 Blockers (`C-B1`–`C-B7`)

| ID | Consolidated Finding | Affected Scope | Required Resolution |
| :--- | :--- | :--- | :--- |
| **C-B1** | **`ACTIVE_APPLY_PHASES` omits `AWAITING_HUMAN` and includes terminal `SAGA_ROLLED_BACK`.** Direct canvas `POST /api/context-graph/terraform/apply-patch` can overwrite `infra/*.tf` during a 24h Saga wait, while a finished rollback blocks future edits forever. | `CUJ 2` (`L73–74`), `§7.3` (`L216`), `Risks` (`L290`), `Item 2` (`L322`), `Item 12` (`L413`) | Add `AWAITING_HUMAN` to `ACTIVE_APPLY_PHASES` and remove terminal `SAGA_ROLLED_BACK` (keeping `SYMPTOM_VERIFIED_CLOSED` excluded). |
| **C-B2** | **Unconditional `degree > 50` deletion disconnects live 5–7-hop paths & hop stepper can re-trigger `ANY SHORTEST` drift.** | `§2.2` (`L156–158`), `CUJ 2` (`L69–71`), `§9` (`L229`), `Item 9` (`L379`) | Keep hubs (`VPC`, `Cluster`, `Namespace`, degree `> 50`) in `ops.graph_nodes` (collapsed in UI, excluded only as *intermediate* expansion relays while never deleting incident seed/target vertices), pre-compute deterministic causal spine subgraphs at Stitcher publish time, and have Context Capsules, `expand_node_neighborhood`, and the `1..8` hop stepper slice that stored subgraph (`<= 60` nodes). |
| **C-B3** | **Phase 1 `npm run build` & `npm test` break on forward/fixture conflicts.** (a) Item 1 adds `build:workflows` to `"build"` in Phase 1 before `scripts/build-workflows.mjs` exists in Phase 5; (b) `Dockerfile` build stage omits `COPY tsconfig.json ./` and drops `INSTALL quack; LOAD quack;`; (c) `CandidateProposalSchema.predeclared_undo_command` `.min(1)` breaks existing Preset B `''` and `'   '` fixtures (`control-plane-stages.test.ts:194, 456`). | `Phases` (`L299–305`), `Item 1` (`L314`), `Item 3` (`L329`), `Item 11` (`L401`), `Item 15` (`L437–438`) | Defer `"build:workflows"` addition in `"build"` to Phase 5; copy `tsconfig.json` and retain `INSTALL quack; LOAD quack;` in `Dockerfile`; keep `CandidateProposalSchema.predeclared_undo_command` as `z.string()` (require `.min(1)` only on `RemediationSagaInputSchema.undo_spec` and optional `ActionHintSchema.predeclared_undo_command`). |
| **C-B4** | **Preset A/B/C/D YAML + CEL expressions and no-arg `new Gate1Validator()` parity are underspecified.** Missing exact `bindings`, `variables[]`, `invariant`, `passTemplate`/`failTemplate` (including `1 * 80 + 40 = 120 <= 200`), and Preset B candidate-only forever-human placement. | `§§4 & 6` (`L180–211`), `Item 8` (`L370`), `Item 13` (`L417–422`), `Item 16` (`L449`) | Include full Preset A and Preset D `Policy` CEL blocks + templates in `Item 13`, state that `new Gate1Validator()` defaults to loading `scenarios/*.yaml` matched by `matchActions` + target node, place Preset B's `modify_stateful_db_config` / `modify_iam_policy` on `specialistFindings` candidates only, and assert the `120 <= 200` test case. |
| **C-B5** | **Temporal Saga Activity interfaces, signal payloads, terminal phases, and canary SQL/comparator are unspecified.** `duckdb-otlp` `0.8.0` uses `duration` (nanoseconds, divided by SQL `1000000`, not `duration_ns` / `1_000_000n`) and `read_otlp_metrics_gauge` / `read_otlp_metrics_sum`. | `§2.3` (`L160`), `§8` (`L220–225`), `Item 9` (`L380`), `Item 11` (`L398–401`), `Item 12` (`L412`) | Define `SagaActivities` TypeScript signatures, `proxyActivities` timeouts/retries, signal payloads, `REJECTED_BY_HUMAN` on reject, `HANDOFF_FAILED` on `24h` timeout, fail-closed canary comparator (`post_apply <= threshold` over `read_otlp_metrics_gauge`/`sum`), `duration / 1000000` SQL view, and `TEMPORAL_ADDRESS=temporal:7233` in default Compose. |
| **C-B6** | **Missing schemas/DDL for ingest SQLite tables, new Zod contracts, HTTP route bodies, and `sreHooks.ts` / `vertexFetch.ts` modifications.** | `Item 3` (`L329–331`), `Item 7` (`L361–363`), `Item 10` (`L383–392`), `Item 12` (`L408–414`) | Specify additive `ingest_dedup` and `ingest_quarantine` DDL inside `./data/runtime_state.sqlite` (outside `kill_switch` txns) + durable `generation_id` column on `runs`; define exact fields for `ScenarioPackManifestSchema`, `PolicyManifestSchema`, `TerraformPatch*Schema`, `TopologyGraphEnvelopeSchema`, and `ControlPlanePort` methods; and add `sreHooks.ts`, `vertexFetch.ts`, and `scripts/golden-traces.json` as `[Modify]` targets. |
| **C-B7** | **Host `npm test` outside Docker lacks `/usr/local/bin/hcledit` & phased delivery boundary needs explicit framing.** | `Overview` (`L9–18`), `§7` (`L213`), `NFRs` (`L282`), `Item 6` (`L354`), `Item 15` (`L437`), `Item 16` (`L449`) | Resolve `HCL_EDIT_BIN ?? 'hcledit'` (with pinned release URL + deterministic test-fixture seam when host `hcledit` is absent on macOS/CI so Docker-free `npm test` passes at every phase), and state explicitly how Phases 1–4 deliver core data-driven Gate 1 + plug-in agents on the 2-container baseline before Phase 5–6 add Compose `temporal` and profiled live connectors (`memory_limit = '256MB'` for 1 GiB pod headroom). |

### 🟡 Majors (`C-M1`–`C-M8`)

| ID | Consolidated Finding | Affected Scope | Required Resolution |
| :--- | :--- | :--- | :--- |
| **C-M1** | **Single Generation Publisher Lease & `openGraph()` Precedence:** Offline `ScenarioPack` rows, `hcledit` `.tf` nodes, and cleansed webhooks must enter `snapshots/gen_<tag>/` through the single Stitcher publisher lease; `server.ts` `openGraph()` precedence (`CONTEXT_GRAPH_SNAPSHOT_DIR` vs `CONTEXT_GRAPH_QUACK_URL`) must be explicit. | `§2`, `§5`, `Item 6`, `Item 9`, `Item 12` | Route seed/`.tf`/webhook records through `parquetStitcher.ts` and document `openGraph()` selection order. |
| **C-M2** | **Reuse `specialistAgent()` & Existing Quota Limiters + Complete `sreHandlers.ts` Loops:** Reuse `sreAgents.ts` `specialistAgent()`, allow `agents/packed/*` to import `defineDomainSpecialist`, reuse `vertexFetch.ts`/`telemetryCollector.ts` constants, clarify 1 loop per session + Gemini bucket, and update `allSpecialistsSettled` + `collectFindings` alongside `spawnSpecialists` (preserving Preset A fallback undo/metric strings). | `§3`, `Item 10`, `Item 12`, `Item 16` | Export `defineDomainSpecialist` from `sreAgents.ts`, allow that import in `ring1-isolation.test.ts`, and update all three `SPECIALIST_RELATIONSHIPS` loops. |
| **C-M3** | **Exact `literals.ts` Arrays, `CREATE PROPERTY GRAPH` SQL & Digest Byte Rules:** List every member of `INCIDENT_PHASES`, `REVERSIBLE_ACTION_CLASSES`, `CANONICAL_ALIAS_KEYS`, `CAUSAL_EDGE_KINDS`, `KNOWN_SPECIALIST_IDS`, and `KNOWN_SYMPTOM_METRICS`; include `ops.graph_nodes.file_path`, exact `CREATE OR REPLACE PROPERTY GRAPH` DDL, and inner SHA-256 byte sorting rules. | `§2.4`, `Item 2`, `Item 9` | Write all literal arrays, PGQ DDL, and inner digest canonicalization rules in `DetailedRange`. |
| **C-M4** | **Webhook Secret Fail-Closed (`401`), Rate Limits, Queue Pinning & `mcp-allowlist.json` Document:** Fail closed (`401`) when a vendor webhook secret is unset, pick one GitLab auth rule per endpoint, pin per-source rate limits, bind each Temporal worker strictly to its own queue, and include the `config/mcp-allowlist.json` schema/example. | `§1`, `§3.2`, `§5`, `§8`, `Item 12` | Lock `401` on unset secrets, numeric webhook QPS cap, strict single-queue worker binding, and `mcp-allowlist.json` JSON shape. |
| **C-M5** | **Boundary Labeling (`B1`–`B5` + `WebUI`) & Single-Concept `Alternatives Considered` Headings:** Align diagram box labels, stack table `Boundary` column, and `###` headings; split bundled Alternatives B–F into focused single-design `###` headings; keep low-level hashes/DDL/regexes in `DetailedRange`. | `## Technical Plan`, `## Alternatives Considered` | Use `B1`–`B5` + `WebUI` consistently, split bundled alternatives, and move low-level hashes/DDL to `DetailedRange`. |
| **C-M6** | **Style, Path Prefix (`../../`), `Item 12a/12b` Split & Canvas Naming Consistency:** Use **Connected Estate Canvas** everywhere, use `../../` for doc-relative paths (labeling package-root CLI commands), split `Item 12` into `12a` and `12b`, tag every modified file in `Item 10` with `([Modify])`, add an imperative verb for `mcpClientBridge.ts`, expand acronyms on first use, and split dense multi-clause steps. | `FeatureRange` & `DetailedRange` | Apply consistent naming, `../../` paths, `12a`/`12b` headings, and `[Modify]` tags. |

### 🟢 Nits (`C-N1`–`C-N4`)

* **C-N1:** Point ASCII diagram Parquet arrow from `B5` (`ingestion`) directly to `B3` (Ring 2 DuckDB Hub), not through Ring 1.
* **C-N2:** Clarify `http://127.0.0.1:18080/` (local Compose default) vs `http://127.0.0.1:18081/` (VM IAP tunnel) in `Verification Plan`, and note ephemeral Cloud Run disk vs persistent Compose/VM volumes for `.tf` writes.
* **C-N3:** Format Preset A assertion substrings as plain inline strings (`"6 * 80 + 40 = 520 > 200"`, `"1 * 80 + 40 = 120 <= 200"`, `"3 * 40 + 40 = 160 <= 200"`, `"jira:PLAT-1092"`) rather than `/escaped/` regexes, and link [`duckdb/ducklake#1283`](https://github.com/duckdb/ducklake/issues/1283) and [`#1870`](https://github.com/duckdb/ducklake/issues/1870).
* **C-N4:** Briefly gloss `scopedEnv` vs `instanceEnv`, Cartography `intel.ontology` / `MatchLinks` / `update_tag`, and legacy `gate3_canary_status: 'not_run_poc'`; remove stray horizontal rule before `Non-Functional Requirements`.

---

## Close — Post-Apply Line Bounds

Re-read of `declarative-context-graph-and-canvas.md` on 2026-11-12. Headings run Overview → Risks (`## Detailed Implementation Plan` at line 306) → Verification Plan (line 559) → line 573. `design_draft.md` matches at 573 lines. Its remaining diff is `Status: Draft` and `./` path prefixes.

| ID | Post-apply location |
| :--- | :--- |
| **C-B1** | CUJ 2 `L76`, §7.3 `L217`, Risks `L301`, Item 2 `L337`, Item 12b `L500–509` |
| **C-B2** | CUJ 2 `L73`, CUJ 3 `L83`, §2 `L157`, §9 `L230`, Item 9 `L425` |
| **C-B3** | Phases `L310`, Item 1 `L325`, Item 3 `L345–360`, Item 11 `L487`, Item 15 `L541–549` |
| **C-B4** | §4 `L181–192`, §6 `L205`, Item 8 `L416`, Item 13 `L510–530`, Item 16 `L551–557` |
| **C-B5** | Stack table `L136`, §8 `L219–226`, Item 9 `L421–438`, Item 11 `L454–488`, Compose `L548` |
| **C-B6** | §2.4 `L164`, Item 3 `L345–360`, Item 7 `L386–408`, Item 10 `L440–452`, Item 12a `L490–498` |
| **C-B7** | Overview `L21`, §7 `L215`, NFRs `L291`, Item 6 `L382`, Phases `L310` |
| **C-M1** | §2 `L155–164`, Item 9 `L425`, Item 12b `L500–509` |
| **C-M2** | §3 `L171`, Item 10 `L440–452`, Item 16 `L551–557` |
| **C-M3** | §2.4 digest rule beside `L164`, Item 2 `L329–343`, Item 9 PGQ DDL `L428` |
| **C-M4** | Diagram `L92–129`, §3.2 `L175`, §5 `L196`, §8 `L219–226`, Item 12a `L490–498` |
| **C-M5** | Boundaries `L92–144`, Alternatives A–H `L235–281` |
| **C-M6** | Canvas name `L68` and `L230`, Items 12a/12b `L490` and `L500` |
| **C-N1** | Parquet arrow `L99–103` (B5 → B3) |
| **C-N2** | Verification Plan `L559–573` (`18080` Compose, `18081` IAP) |
| **C-N3** | Preset A strings in §4 and Item 13; DuckLake links under Alternative D `L253–257` |
| **C-N4** | `scopedEnv` / `instanceEnv` `L176`, Cartography gloss `L137`, `gate3_canary_status` `L205`. No horizontal rule before `## Non-Functional Requirements` (`L283`). |

Stage 9 is closed. The design pipeline stops here. Implementation starts at Phase 1 of the design doc. `/egm-drift-report` applies after that code exists.

## Traceability Matrix

| Raw Stage & Reviewer Finding | Consolidated ID |
| :--- | :--- |
| Stage 5 `M2`; Stage 6 `#3`; Stage 7 `egm-design` `B1`; Stage 8 `M1` | **C-B1** |
| Stage 5 `M1`; Stage 6 `#9`; Stage 7 `egm-design` `B2`; Stage 8 `B1`; Stage 9 `readiness` `M9` | **C-B2** |
| Stage 9 `readiness` `B1`, `N11`; Stage 9 `codebase` `B1`, `B2`, `M11` | **C-B3** |
| Stage 6 `#4`; Stage 9 `readiness` `B2`; Stage 9 `codebase` `B3`, `M12` | **C-B4** |
| Stage 6 `#6`; Stage 7 `egm-design` `M1`; Stage 8 `N1`; Stage 9 `readiness` `B3`; Stage 9 `codebase` `M10` | **C-B5** |
| Stage 5 `M3`; Stage 7 `egm-design` `M2(a)`; Stage 8 `M3`; Stage 9 `readiness` `B4`, `B5`; Stage 9 `codebase` `B4`, `B5`, `M7` | **C-B6** |
| Stage 5 `B1`; Stage 6 `#10`, `N16`; Stage 7 `egm-design` `M2(c)`, `N10`; Stage 8 `N1`; Stage 9 `readiness` `B6` | **C-B7** |
| Stage 6 `#1`; Stage 8 `M2`; Stage 9 `codebase` `M8` | **C-M1** |
| Stage 5 `M4`; Stage 6 `#7`, `#11`, `#12`; Stage 7 `egm-design` `M2(b)`; Stage 8 `M4`; Stage 9 `readiness` `M8`; Stage 9 `codebase` `M9` | **C-M2** |
| Stage 6 `#2`, `#8`; Stage 8 `M5`; Stage 9 `readiness` `M7`, `M9`; Stage 9 `codebase` `M10`, `N13`, `N14` | **C-M3** |
| Stage 6 `N15`; Stage 7 `egm-design` `M2(d–e)`; Stage 8 `N1`; Stage 9 `readiness` `M10` | **C-M4** |
| Stage 5 `M5`; Stage 6 `#5`; Stage 7 `egm-structural` `M3`; Stage 8 `M5`, `N1` | **C-M5** |
| Stage 7 `egm-style` `M4`; Stage 9 `egm-style` `M1–M7`, `N1–N8`; Stage 9 `codebase` `M7` | **C-M6** |
| Stage 5 `N1–N2`; Stage 6 `N13–N15`; Stage 7 `N1–N6`; Stage 9 `readiness` `N11`; Stage 9 `codebase` `M6` | **C-N1..C-N4** |

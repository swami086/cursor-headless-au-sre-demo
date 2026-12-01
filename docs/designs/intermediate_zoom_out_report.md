# Goldfish Review Report — Stage 8: Intermediate Zoom Out Review

* **Target:** [`declarative-context-graph-and-canvas.md`](./declarative-context-graph-and-canvas.md) (`Full File: Lines 1–468`)
* **Reviewer:** `[Stage 8 Intermed Zoom Out](3e13a1fa-2eb2-4787-8180-4266c7c17247)` (`egm-zoom-out`, Grok 4.7)
* **Standard:** `zoom-out-standard.md`
* **Upstream Inputs:** [`zoom_out_report.md`](./zoom_out_report.md), [`comprehension_report.md`](./comprehension_report.md), [`critic_report.md`](./critic_report.md)

---

## Prioritized Synthesis & Guardrails Against Over-Remediation

### 🔴 B1. Single Published Causal Subgraph Sliced by Hop (No Second Runtime Path Engine)
* **Affected Scope:** `§2.2` (`L156–158`), `CUJ 2` (`L69–71`), `§9` (`L229`) — mediates Stage 5 M1, Stage 6 #9, Stage 7 B2.
* **Guidance:** The Stitcher runs `duckpgq` at generation publish time and stores the canonical causal subgraph; Context Capsules, `expand_node_neighborhood`, and the canvas hop stepper (`1..8`, default `3`) slice that stored subgraph by hop rather than re-running non-deterministic `ANY SHORTEST`. Keep container/high-degree hubs (`VPC`, `Cluster`, `Namespace`, degree `> 50`) in `ops.graph_nodes` (collapsed in UI and capped at `<= 60` nodes per query) instead of deleting vertices that could disconnect seed/shared nodes, while Gate 1 continues resolving capacity bindings via the 8 direct port methods.

### 🟡 M1. Fix `ACTIVE_APPLY_PHASES` Membership Instead of Adding a Second Lock Service
* **Affected Scope:** `CUJ 2` (`L73–74`), `§7.3` (`L216`) — mediates Stage 5 M2, Stage 6 #3, Stage 7 B1.
* **Guidance:** Add `AWAITING_HUMAN` to `ACTIVE_APPLY_PHASES` and remove terminal `SAGA_ROLLED_BACK` (keeping `SYMPTOM_VERIFIED_CLOSED` excluded). Canvas `apply-patch` stays the idle writer; `remediationSagaWorkflow` stays the parked incident writer.

### 🟡 M2. Single Generation Publisher Lease Across Seed, `.tf`, Webhooks & Cartography
* **Affected Scope:** `§2` (`L149–164`), `§5` (`L200`), `Item 6` (`L355`) — mediates Stage 6 #1.
* **Guidance:** Ring 3 emits normalized records (`ScenarioPack` rows, `indexTerraformDirectory` `.tf` nodes, cleansed webhooks); the Stitcher's single publisher lease is the sole writer performing `fsync` + `rename` onto `snapshots/gen_<tag>/`.

### 🟡 M3. Keep Generation Pins & Webhook Quarantine Inside Existing SQLite / `RuntimeStateStore` File
* **Affected Scope:** `G4` (`L35`), `§5` (`L200`), `NFRs` (`L279–280`) — mediates Stage 5 M3, Stage 7 M2(a).
* **Guidance:** Store `generation_id` on the existing `runs` record (and Saga input, skipping run-retention prune while a Saga is open) and place additive `ingest_dedup` / `ingest_quarantine` tables in `./data/runtime_state.sqlite` outside `kill_switch` `BEGIN IMMEDIATE` transactions rather than opening a third SQLite database file.

### 🟡 M4. Reuse Existing `specialistAgent()` & Quota Constants (`maxSteps: 4`)
* **Affected Scope:** `G2` (`L33`), `§3` (`L169–178`), `Item 10` (`L387`) — mediates Stage 5 M4, Stage 6 #7 & #11, Stage 7 M2(b).
* **Guidance:** Export a thin `defineDomainSpecialist` wrapper around `specialistAgent()` in `src/agent-pkg/agents/sreAgents.ts` (allowing `agents/packed/*` to import it), reuse `vertexFetch.ts` (`45 QPM` / `160k TPM`) and `telemetryCollector.ts` (`14` calls / `55k` tokens), keep `maxSteps: 4`, and clarify that one session binds one loop (`sre_loop_small`, `sre_loop_hybrid`, or `sre_loop_frontier`).

### 🟡 M5. Altitude Discipline Between `FeatureRange` (`L1–294`) and `DetailedRange` (`L295–468`)
* **Affected Scope:** `§§2–8` vs `Items 1–16` — mediates Stage 5 M5, Stage 6 #2/#4/#8, Stage 7 M1.
* **Guidance:** Keep `FeatureRange` at architectural invariants (one-line digest rule, fail-closed canary rule, `HCL_EDIT_BIN` host seam) and place full YAML/CEL text, `literals.ts` arrays, SQL DDL, regexes, and 64-char SHA-256 tarball hashes in `DetailedRange`.

### 🟢 N1. Compose, Boundary Labels (`B1`–`B5`), Queue Binding & `256MB` DuckDB Limit
* Keep loopback `temporal` in default Compose (required by `CUJ 1`) while `npm test` stays server-less when `TEMPORAL_ADDRESS` is unset; label diagram boxes `B1`–`B5`; fail closed (`401`) on unset webhook secrets; bind each worker to its own queue; use `memory_limit = '256MB'` for 1 GiB pod headroom; and use existing `REJECTED_BY_HUMAN` / `HANDOFF_FAILED` phases for Saga reject/timeout.

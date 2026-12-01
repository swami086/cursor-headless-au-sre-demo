# Goldfish Review Report — Stage 7: Critic Review (`FeatureRange`)

* **Target:** [`declarative-context-graph-and-canvas.md`](./declarative-context-graph-and-canvas.md) (`FeatureRange: Lines 1–294`)
* **Reviewers:**
  * `[Stage 7 Critic Design](58105343-0438-4a9f-8dc4-dcb84d0ac6a0)` (`egm-design`, `feature-spec-standard.md`)
  * `[Stage 7 Critic Structural](20ddb669-001b-428c-b661-2a7e31cf21b7)` (`egm-structural`, `feature-spec-standard.md`)
  * `[Stage 7 Critic Style](5b83a091-a520-48b3-865d-6d3ecb690501)` (`egm-style`)

---

## Prioritized Findings

### 🔴 B1. Direct Canvas `apply-patch` Can Mutate `.tf` While a Run Is Parked at `AWAITING_HUMAN` (`egm-design`)
* **Affected Scope:** `CUJ 2` (`L73–74`), `§7.3` (`L216`), `Risks & Mitigations` (`L290`)
* **Finding:** `ACTIVE_APPLY_PHASES` omits `AWAITING_HUMAN` (the 24-hour Saga approval wait) while including terminal `SAGA_ROLLED_BACK`. A direct `POST /api/context-graph/terraform/apply-patch` during `AWAITING_HUMAN` bypasses the Saga's human Signal, canary, and compensator, whereas a completed `SAGA_ROLLED_BACK` run blocks future edits forever.
* **Guidance:** Include `AWAITING_HUMAN` in `ACTIVE_APPLY_PHASES` (or route canvas `.tf` commits through the same `remediationSagaWorkflow` approval gate) and remove terminal `SAGA_ROLLED_BACK` / `SYMPTOM_VERIFIED_CLOSED` from the blocking set.

### 🔴 B2. Unconditional `degree > 50` Stripping Can Disconnect Incident Seed / Spine Nodes (`egm-design`)
* **Affected Scope:** `Problem #3` (`L26`), `G1` (`L32`), `§2.2` (`L156–157`), `Risks & Mitigations` (`L288`)
* **Finding:** Dropping every vertex with degree `> 50` without exempting the incident's target service/deployment or shared repo/IAM nodes can sever real 5-to-7-hop chains in `--profile live-connectors`, and readers are not explicitly bound to serve the Stitcher's pre-computed deterministic spine path.
* **Guidance:** Exempt incident seed/target vertices from degree pruning, enforce per-query node caps (`<= 60` nodes) with deterministic lexicographical edge ordering, and serve the stored canonical spine path across Context Capsules, `expand_node_neighborhood`, and the canvas.

### 🟡 M1. `otlp` `0.8.0` Column Name (`duration`, Not `duration_ns` / `1_000_000n`) & Canary Metric Source (`egm-design`)
* **Affected Scope:** `NG4` (`L44`), `§2.3` (`L160`), `§8.1` (`L223`)
* **Finding:** `duckdb-otlp` `0.8.0` exposes `duration` (INT64 nanoseconds), not `duration_ns`, SQL integers do not use JS `n` suffixes (`1000000`, not `1_000_000n`), and `read_otlp_metrics_gauge` / `read_otlp_metrics_sum` must be named explicitly with a fail-closed rule when canary samples are absent.

### 🟡 M2. Durable Generation Refcount Pins, 4-Specialist Call Budget & 1 GiB Pod Memory (`egm-design`)
* **Affected Scope:** `§2.2` (`L158`), `§3.3` (`L176–178`), `NFRs` (`L279–280`)
* **Finding:** (a) Generation pruner needs durable workflow `generation_id` pins in SQLite so a worker restart doesn't prune a parked Saga's snapshot; (b) 4 live specialists × 4 steps + decide can exceed `14` LLM calls unless `maxSteps` is `3` (`4 * 3 + 1 = 13 <= 14`) when >3 specialists run; (c) `memory_limit = '256MB'` fits 1 GiB Cloud Run pods better than `'512MB'`; (d) each Temporal worker must poll strictly its own task queue; and (e) unset webhook secrets must fail closed with `401`.

### 🟡 M3. Conflicting Boundary Numbering & Bundled `Alternatives Considered` Headings (`egm-structural`)
* **Affected Scope:** `## Technical Plan (Architecture)` (`L83–230`), `## Alternatives Considered` (`L232–268`)
* **Finding:** Diagram boxes (`5, 1, 3, 2, 4`), stack table `Boundary` labels, and `### 1..9` headings use three different numbering maps; Alternatives B–F bundle multiple distinct designs into single `Pros/Cons` blocks.
* **Guidance:** Use consistent `B1`–`B5` (+ `WebUI`) labels across diagram, table, and headings, and give each rejected alternative a focused single-concept heading.

### 🟡 M4. Dense Opening/Procedural Sentences, Three Canvas Names & Mixed Path Roots (`egm-style`)
* **Affected Scope:** `L1, 13–18, 32–37, 54, 63, 85–145, 188, 192, 216, 244`
* **Finding:** Standardize on one canvas name (**Connected Estate Canvas**), use `../../` consistently for repo-relative paths from `docs/designs/`, break multi-clause apply/Saga steps into numbered sub-steps (fixing `"back to SAGA_ROLLED_BACK"` phrasing), write Preset A assertion substrings as plain inline strings instead of `/regex/` slashes, and expand acronyms (`AST`, `SCM`, `APOC`, `QPM`, `TPM`, `CEL`, `MCP`, `OTTL`, `DAG`) on first use.

### 🟢 N1–N6. Diagram Arrow Target, macOS `hcledit` Fallback & Link Hygiene (`egm-design`, `egm-structural`, `egm-style`)
* Point ASCII Parquet arrow from Boundary 5 directly into Ring 2 (not through Ring 1); note `HCL_EDIT_BIN` / Homebrew `hcledit` fallback on macOS hosts; link `duckdb/ducklake#1283` and `#1870` as full GitHub URLs; remove extra horizontal rule at `L270`.

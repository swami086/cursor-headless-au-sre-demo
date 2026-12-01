# Goldfish Review Report — Stage 5: Initial Zoom Out Review

* **Target:** [`declarative-context-graph-and-canvas.md`](./declarative-context-graph-and-canvas.md) (`Full File: Lines 1–468`)
* **Reviewer:** `[Stage 5 Initial Zoom Out](5db2b3b5-a867-4fef-b48c-f8b7dcbfcfbd)` (`egm-zoom-out`, Grok 4.7)
* **Standard:** `zoom-out-standard.md`

---

## Prioritized Findings

### 🔴 B1. Multi-Platform Scope Bundling & Runtime Shape Expansion (`egm-zoom-out`)
* **Affected Scope:** `Overview` (`L9–18`), `The Problem` (`L20–28`), `Goals G1–G6` (`L30–37`), `Five Execution Boundaries` (`L86–131`), `Implementation Phases` (`L297–306`)
* **Finding:** Bundles declarative Gate 1 policy, multi-package `PackedExports` specialists, a CNCF inventory plane (Cartography `0.144.0` + Neo4j `5.26.33` + Parquet Stitcher), OTel Collector, Cytoscape canvas, `hcledit` `.tf` writes, and Temporal `1.25.0` into one delivery, adding a 3rd default Compose container (`temporal`) and an in-process `512 MB` DuckDB session beside the existing `:9494` Quack sidecar.
* **Guidance:** Either sequence delivery so YAML-backed Gate 1 + multi-package `PackedExports` land first on the existing two-service seed baseline with live connectors/Temporal profile-isolated, or explicitly document the updated memory/Compose footprint and move `temporal` behind its own Compose profile if 2-container parity is required.

### 🟡 M1. Dual `ReadOnlyContextGraphPort` Implementations & Pre-Computed DuckPGQ Workaround (`egm-zoom-out`)
* **Affected Scope:** `§2 DuckDB 2.0 Context Graph Hub` (`L147–164`), `Alternative B` (`L240–244`), `Item 9` (`L375–381`)
* **Finding:** Keeps `DuckDBQuackGraphRepository` frozen with 8 methods while putting 5 optional discovery/canvas methods on `DuckDBSnapshotGraphRepository`, and works around `duckpgq` `ANY SHORTEST` non-determinism by pre-computing paths at publish time.
* **Guidance:** Keep one active runtime repository contract per mode and ensure the pre-computed spine path is the single source read by specialists, canvas, and Gate 1.

### 🟡 M2. Two `.tf` Writers (Canvas Synchronous Route vs. Temporal Saga) & Ephemeral Cloud Run Disk (`egm-zoom-out`)
* **Affected Scope:** `Problem #5` (`L28`), `G6` (`L37`), `§§7–8` (`L212–226`), `Items 6 & 11` (`L350–401`)
* **Finding:** Exposes both synchronous `POST /api/context-graph/terraform/apply-patch` and asynchronous `remediationSagaWorkflow` `.tf` writes, and local `infra/*.tf` writes do not persist across Cloud Run container recycles.
* **Guidance:** Gate both paths behind one file/run lock (`AWAITING_HUMAN` included in `ACTIVE_APPLY_PHASES`), and state explicitly that `.tf` disk writes persist on Docker/VM volumes while Cloud Run instances are ephemeral.

### 🟡 M3. Separate Webhook SQLite Tables Outside `RuntimeStateStore` (`egm-zoom-out`)
* **Affected Scope:** `G4` (`L35`), `§5` (`L193–200`), `Item 7` (`L358–364`)
* **Finding:** Places `ingest_dedup` and `ingest_quarantine` in unspecified SQLite tables outside `RuntimeStateStore` even when `RUNTIME_STATE_DRIVER=firestore`.
* **Guidance:** Specify the exact SQLite file path (`./data/ingest_state.sqlite`), DDL, and retention rules so `kill_switch` transactions and `FirestoreRuntimeStateStore` stay unaffected.

### 🟡 M4. Reuse Existing `specialistAgent()` & Quota Constants (`egm-zoom-out`)
* **Affected Scope:** `§3` (`L166–178`), `Item 10` (`L383–392`)
* **Finding:** `src/agent-pkg/agents/sreAgents.ts` already defines `specialistAgent()`, `vertexFetch.ts` defines `MISTRAL_QPM_LIMIT = 45` / `MISTRAL_TPM_LIMIT = 160_000`, and `telemetryCollector.ts` defines `COST_CEILING_CALLS = 14` / `COST_CEILING_TOKENS = 55_000`.
* **Guidance:** Refactor/export the existing `specialistAgent()` factory in `sreAgents.ts` rather than duplicating it, and wire plug-in calls into the existing `vertexFetch.ts` and `telemetryCollector.ts` limiters.

### 🟡 M5. Low-Level Implementation Details Inside High-Level `Technical Plan` (`egm-zoom-out`)
* **Affected Scope:** `§§2–8` (`L147–230`)
* **Finding:** `FeatureRange` embeds `NOT NULL` column lists, `uid 7474`, regexes, and 64-char SHA-256 tarball hashes that belong in `DetailedRange`.
* **Guidance:** Keep high-level architecture focused on component responsibilities and boundaries, placing exact DDL, regexes, and checksums in `Detailed Implementation Plan`.

### 🟢 N1–N2. Port `18080` vs `18081` & Default Compose Profile Consistency (`egm-zoom-out`)
* **Affected Scope:** `NG1` (`L41`), `CUJ 1` (`L54`), `Item 15` (`L441`), `Verification Plan` (`L463`)
* **Guidance:** Clarify `127.0.0.1:18080` (Compose default) vs `:18081` (IAP VM tunnel), and align `NG1` wording with loopback `temporal` in Compose.

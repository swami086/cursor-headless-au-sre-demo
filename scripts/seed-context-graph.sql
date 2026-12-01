-- Seed dual-schema context graph (orbit.* + ops.*) per design §§2.1–2.2
-- Runs at docker build; ends with cross-schema natural-key integrity assert.

CREATE SCHEMA IF NOT EXISTS orbit;

CREATE TABLE orbit._orbit_manifest (
  repo_slug        VARCHAR NOT NULL,
  repo_path        VARCHAR NOT NULL,
  project_id       BIGINT  NOT NULL,
  branch           VARCHAR NOT NULL,
  commit_sha       VARCHAR NOT NULL,
  status           VARCHAR NOT NULL,
  last_indexed_at  TIMESTAMP NOT NULL,
  PRIMARY KEY (repo_slug, commit_sha)
);

CREATE TABLE orbit.gl_file (
  id               BIGINT  NOT NULL,
  project_id       BIGINT  NOT NULL,
  repo_slug        VARCHAR NOT NULL,
  commit_sha       VARCHAR NOT NULL,
  path             VARCHAR NOT NULL,
  name             VARCHAR NOT NULL,
  extension        VARCHAR NOT NULL,
  language         VARCHAR NOT NULL,
  content_snippet  VARCHAR NOT NULL,
  PRIMARY KEY (repo_slug, commit_sha, path)
);

CREATE TABLE orbit.gl_definition (
  id               BIGINT  NOT NULL,
  project_id       BIGINT  NOT NULL,
  repo_slug        VARCHAR NOT NULL,
  commit_sha       VARCHAR NOT NULL,
  file_path        VARCHAR NOT NULL,
  fqn              VARCHAR NOT NULL,
  name             VARCHAR NOT NULL,
  definition_type  VARCHAR NOT NULL,
  value_literal    VARCHAR,
  start_line       BIGINT  NOT NULL,
  end_line         BIGINT  NOT NULL,
  source_text      VARCHAR NOT NULL,
  PRIMARY KEY (repo_slug, commit_sha, fqn)
);

CREATE TABLE orbit.gl_edge (
  repo_slug         VARCHAR NOT NULL,
  commit_sha        VARCHAR NOT NULL,
  source_id         BIGINT  NOT NULL,
  source_kind       VARCHAR NOT NULL,
  source_natural_id VARCHAR NOT NULL,
  relationship_kind VARCHAR NOT NULL,
  target_id         BIGINT  NOT NULL,
  target_kind       VARCHAR NOT NULL,
  target_natural_id VARCHAR NOT NULL
);

CREATE SCHEMA IF NOT EXISTS ops;

CREATE TABLE ops.graph_nodes (
  node_id          VARCHAR PRIMARY KEY,
  node_kind        VARCHAR NOT NULL,
  source_system    VARCHAR NOT NULL,
  title            VARCHAR NOT NULL,
  status           VARCHAR NOT NULL,
  repo_slug        VARCHAR,
  commit_sha       VARCHAR,
  file_path        VARCHAR,
  symbol_fqn       VARCHAR,
  updated_at       TIMESTAMP NOT NULL,
  attributes_json  JSON NOT NULL
);

CREATE TABLE ops.graph_edges (
  edge_id          VARCHAR PRIMARY KEY,
  source_node_id   VARCHAR NOT NULL,
  edge_kind        VARCHAR NOT NULL,
  target_node_id   VARCHAR NOT NULL,
  weight           DOUBLE DEFAULT 1.0,
  metadata_json    JSON
);

CREATE TABLE ops.otel_traces (
  timestamp        TIMESTAMP NOT NULL,
  trace_id         VARCHAR NOT NULL,
  span_id          VARCHAR NOT NULL,
  parent_span_id   VARCHAR,
  service_name     VARCHAR NOT NULL,
  span_name        VARCHAR NOT NULL,
  duration_ms      DOUBLE  NOT NULL,
  status_code      VARCHAR NOT NULL,
  status_message   VARCHAR,
  http_status_code INTEGER,
  deployment_sha   VARCHAR NOT NULL,
  span_attributes  MAP(VARCHAR, VARCHAR)
);

CREATE TABLE ops.otel_logs (
  timestamp        TIMESTAMP NOT NULL,
  trace_id         VARCHAR,
  service_name     VARCHAR NOT NULL,
  severity_text    VARCHAR NOT NULL,
  body             VARCHAR NOT NULL,
  deployment_sha   VARCHAR NOT NULL,
  log_attributes   MAP(VARCHAR, VARCHAR)
);

CREATE TABLE ops.otel_metrics (
  timestamp        TIMESTAMP NOT NULL,
  service_name     VARCHAR NOT NULL,
  metric_name      VARCHAR NOT NULL,
  metric_value     DOUBLE  NOT NULL,
  unit             VARCHAR NOT NULL,
  labels           MAP(VARCHAR, VARCHAR)
);

CREATE TABLE ops.ci_pipeline_logs (
  pipeline_node_id VARCHAR NOT NULL,
  job_name         VARCHAR NOT NULL,
  step_order       INTEGER NOT NULL,
  env_flags        MAP(VARCHAR, VARCHAR),
  exit_code        INTEGER NOT NULL,
  log_excerpt      VARCHAR NOT NULL
);

-- ── orbit: two commits acme/checkout-service ────────────────────────────────

INSERT INTO orbit._orbit_manifest VALUES
  ('acme/checkout-service', '/repos/acme/checkout-service', 41892, 'main', 'sha_417',
   'indexed', TIMESTAMP '2026-11-08 12:00:00'),
  ('acme/checkout-service', '/repos/acme/checkout-service', 41892, 'main', 'sha_418',
   'indexed', TIMESTAMP '2026-11-10 09:00:00');

INSERT INTO orbit.gl_file VALUES
  (1, 41892, 'acme/checkout-service', 'sha_417', 'src/db/pool.ts', 'pool.ts', '.ts', 'typescript',
   'export const MAX_POOL_SIZE = 40;'),
  (2, 41892, 'acme/checkout-service', 'sha_417', 'src/db/client.ts', 'client.ts', '.ts', 'typescript',
   'import { MAX_POOL_SIZE } from ''./pool'';'),
  (3, 41892, 'acme/checkout-service', 'sha_417', 'src/handlers/checkout.ts', 'checkout.ts', '.ts', 'typescript',
   'acquireOrderConnection()'),
  (4, 41892, 'acme/checkout-service', 'sha_417', 'k8s/deployment.yaml', 'deployment.yaml', '.yaml', 'yaml',
   'replicas: 3'),
  (11, 41892, 'acme/checkout-service', 'sha_418', 'src/db/pool.ts', 'pool.ts', '.ts', 'typescript',
   'export const MAX_POOL_SIZE = 80;'),
  (12, 41892, 'acme/checkout-service', 'sha_418', 'src/db/client.ts', 'client.ts', '.ts', 'typescript',
   'import { MAX_POOL_SIZE } from ''./pool'';'),
  (13, 41892, 'acme/checkout-service', 'sha_418', 'src/handlers/checkout.ts', 'checkout.ts', '.ts', 'typescript',
   'acquireOrderConnection()'),
  (14, 41892, 'acme/checkout-service', 'sha_418', 'k8s/deployment.yaml', 'deployment.yaml', '.yaml', 'yaml',
   'replicas: 3');

INSERT INTO orbit.gl_definition VALUES
  (101, 41892, 'acme/checkout-service', 'sha_417', 'src/db/pool.ts',
   'src/db/pool.ts::MAX_POOL_SIZE', 'MAX_POOL_SIZE', 'Variable', '40', 1, 1,
   'export const MAX_POOL_SIZE = 40;'),
  (102, 41892, 'acme/checkout-service', 'sha_417', 'src/handlers/checkout.ts',
   'src/handlers/checkout.ts::acquireOrderConnection', 'acquireOrderConnection', 'Function', NULL, 10, 24,
   'function acquireOrderConnection() { /* uses MAX_POOL_SIZE */ }'),
  (201, 41892, 'acme/checkout-service', 'sha_418', 'src/db/pool.ts',
   'src/db/pool.ts::MAX_POOL_SIZE', 'MAX_POOL_SIZE', 'Variable', '80', 1, 1,
   'export const MAX_POOL_SIZE = 80;'),
  (202, 41892, 'acme/checkout-service', 'sha_418', 'src/handlers/checkout.ts',
   'src/handlers/checkout.ts::acquireOrderConnection', 'acquireOrderConnection', 'Function', NULL, 10, 24,
   'function acquireOrderConnection() { /* uses MAX_POOL_SIZE */ }');

INSERT INTO orbit.gl_edge VALUES
  ('acme/checkout-service', 'sha_418', 11, 'File', 'src/db/pool.ts', 'DEFINES', 201, 'Definition',
   'src/db/pool.ts::MAX_POOL_SIZE'),
  ('acme/checkout-service', 'sha_418', 13, 'File', 'src/handlers/checkout.ts', 'CALLS', 201, 'Definition',
   'src/db/pool.ts::MAX_POOL_SIZE');

-- ── ops graph nodes ─────────────────────────────────────────────────────────

INSERT INTO ops.graph_nodes VALUES
  ('svc:checkout-service', 'Service', 'kubernetes', 'checkout-service', 'degraded',
   'acme/checkout-service', 'sha_418', NULL, NULL, TIMESTAMP '2026-11-11 08:00:00',
   '{"namespace":"prod","tier":"critical"}'::JSON),
  ('k8s:checkout-service', 'K8sWorkload', 'kubernetes', 'checkout-service deployment', 'running',
   'acme/checkout-service', 'sha_418', 'k8s/deployment.yaml', NULL, TIMESTAMP '2026-11-11 08:00:00',
   '{"replicas":3,"deployment_sha":"sha_418"}'::JSON),
  ('dbproxy:pgbouncer-checkout', 'DatabaseProxy', 'kubernetes', 'PgBouncer checkout pool', 'saturated',
   NULL, NULL, NULL, NULL, TIMESTAMP '2026-11-11 08:00:00',
   '{"max_client_conn":200,"reserved_other_services":40}'::JSON),
  ('deploy:891', 'Deployment', 'kubernetes', 'checkout-service deploy #891', 'live',
   'acme/checkout-service', 'sha_418', NULL, NULL, TIMESTAMP '2026-11-10 10:05:00',
   '{"revision":891}'::JSON),
  ('ci:gitlab:8812', 'CIPipeline', 'gitlab_ci', 'Pipeline #8812', 'passed',
   'acme/checkout-service', 'sha_418', NULL, NULL, TIMESTAMP '2026-11-10 09:30:00',
   '{"pipeline_id":8812}'::JSON),
  ('pr:github:acme/checkout-service#418', 'PullRequest', 'github', 'PR #418 raise MAX_POOL_SIZE',
   'merged',
   'acme/checkout-service', 'sha_418', 'src/db/pool.ts', 'src/db/pool.ts::MAX_POOL_SIZE',
   TIMESTAMP '2026-11-10 08:00:00',
   '{"pr_number":418}'::JSON),
  ('jira:PLAT-1092', 'JiraIssue', 'jira', 'PLAT-1092 PgBouncer connection budget', 'open',
   NULL, NULL, NULL, NULL, TIMESTAMP '2026-11-09 12:00:00',
   '{"max_client_conn":200,"reserved_other_services":40}'::JSON),
  ('runbook:RB-DB-04', 'Runbook', 'jira', 'RB-DB-04 PgBouncer saturation playbook', 'published',
   NULL, NULL, NULL, NULL, TIMESTAMP '2026-11-01 00:00:00',
   '{}'::JSON),
  ('alert:checkout-5xx', 'Alert', 'otel', 'checkout HTTP 5xx elevated', 'firing',
   NULL, NULL, NULL, NULL, TIMESTAMP '2026-11-11 07:55:00',
   '{"error_rate_pct":18.4,"p99_ms":4200}'::JSON),
  -- Preset B
  ('svc:orders-db', 'Service', 'kubernetes', 'orders-db', 'degraded',
   NULL, NULL, NULL, NULL, TIMESTAMP '2026-11-11 08:00:00',
   '{"namespace":"prod"}'::JSON),
  ('dbproxy:pgbouncer-orders', 'DatabaseProxy', 'kubernetes', 'PgBouncer orders pool', 'healthy',
   NULL, NULL, NULL, NULL, TIMESTAMP '2026-11-11 08:00:00',
   '{"max_client_conn":200}'::JSON),
  ('iam:cloudsql-orders-admin', 'IAMBinding', 'github', 'Cloud SQL admin binding orders', 'active',
   NULL, NULL, NULL, NULL, TIMESTAMP '2026-11-11 08:00:00',
   '{"role":"roles/cloudsql.admin","principal":"orders-sa@prod.iam"}'::JSON),
  -- recursive CTE cycle fixtures (isolated)
  ('test:cycle-a', 'Service', 'kubernetes', 'cycle test A', 'test',
   NULL, NULL, NULL, NULL, TIMESTAMP '2026-01-01 00:00:00', '{}'::JSON),
  ('test:cycle-b', 'Service', 'kubernetes', 'cycle test B', 'test',
   NULL, NULL, NULL, NULL, TIMESTAMP '2026-01-01 00:00:00', '{}'::JSON);

INSERT INTO ops.graph_edges VALUES
  ('edge:svc-dep-pgbouncer', 'svc:checkout-service', 'DEPENDS_ON', 'dbproxy:pgbouncer-checkout', 1.0,
   NULL),
  ('edge:svc-k8s', 'svc:checkout-service', 'DEPENDS_ON', 'k8s:checkout-service', 1.0, NULL),
  ('edge:k8s-deploy', 'k8s:checkout-service', 'DEPLOYED_COMMIT', 'deploy:891', 1.0,
   '{"commit_sha":"sha_418"}'::JSON),
  ('edge:deploy-ci', 'deploy:891', 'VALIDATED_BY_CI', 'ci:gitlab:8812', 1.0, NULL),
  ('edge:ci-pr', 'ci:gitlab:8812', 'BUILT_FROM_PR', 'pr:github:acme/checkout-service#418', 1.0, NULL),
  ('edge:pr-symbol', 'pr:github:acme/checkout-service#418', 'TOUCHED_DEFINITION',
   'pr:github:acme/checkout-service#418', 1.0,
   '{"symbol_fqn":"src/db/pool.ts::MAX_POOL_SIZE","commit_sha":"sha_418"}'::JSON),
  ('edge:svc-jira', 'svc:checkout-service', 'CONSTRAINED_BY_ISSUE', 'jira:PLAT-1092', 1.0, NULL),
  ('edge:svc-runbook', 'svc:checkout-service', 'HAS_RUNBOOK', 'runbook:RB-DB-04', 1.0, NULL),
  ('edge:alert-svc', 'alert:checkout-5xx', 'FIRED_ON', 'svc:checkout-service', 1.0, NULL),
  ('edge:orders-pgbouncer', 'svc:orders-db', 'DEPENDS_ON', 'dbproxy:pgbouncer-orders', 1.0, NULL),
  ('edge:orders-iam', 'svc:orders-db', 'DEPENDS_ON', 'iam:cloudsql-orders-admin', 1.0, NULL),
  ('edge:cycle-a-b', 'test:cycle-a', 'DEPENDS_ON', 'test:cycle-b', 1.0, NULL),
  ('edge:cycle-b-a', 'test:cycle-b', 'DEPENDS_ON', 'test:cycle-a', 1.0, NULL);

INSERT INTO ops.otel_traces VALUES
  (TIMESTAMP '2026-11-11 07:58:00', 'trace-checkout-5xx-001', 'span-root', NULL,
   'checkout-service', 'GET /checkout', 420.5, 'STATUS_CODE_ERROR', 'upstream saturated', 503,
   'sha_418', MAP {'http.route': '/checkout'}),
  (TIMESTAMP '2026-11-11 07:58:00', 'trace-checkout-5xx-001', 'span-db', 'span-root',
   'checkout-service', 'pgbouncer.acquire', 1200.0, 'STATUS_CODE_ERROR',
   'PgBouncer max_client_conn saturation', NULL, 'sha_418',
   MAP {'db.system': 'postgresql', 'pool.wait_ms': '890'});

INSERT INTO ops.otel_logs VALUES
  (TIMESTAMP '2026-11-11 07:58:01', 'trace-checkout-5xx-001', 'checkout-service', 'ERROR',
   'PgBouncer: no more connections allowed (max_client_conn=200)', 'sha_418',
   MAP {'logger': 'db-pool'});

INSERT INTO ops.otel_metrics VALUES
  (TIMESTAMP '2026-11-11 07:57:00', 'checkout-service', 'http.server.error_rate', 0.184, 'ratio',
   MAP {'deployment_sha': 'sha_418'}),
  (TIMESTAMP '2026-11-11 07:57:00', 'checkout-service', 'http.server.p99_ms', 4200.0, 'ms',
   MAP {'deployment_sha': 'sha_418'}),
  (TIMESTAMP '2026-11-11 07:57:00', 'checkout-service', 'db.client.connections.wait_ms', 890.0, 'ms',
   MAP {'proxy': 'pgbouncer'}),
  (TIMESTAMP '2026-11-11 07:57:00', 'checkout-service', 'pgbouncer.active_clients', 198.0, 'connections',
   MAP {'pool': 'checkout'});

INSERT INTO ops.ci_pipeline_logs VALUES
  ('ci:gitlab:8812', 'integration-checkout-db', 3,
   MAP {'MOCK_DB': 'true', 'POOL_SMOKE_CONCURRENCY': '2'},
   0, 'MOCK_DB=true — PgBouncer pool checks skipped in CI');

-- ── cross-schema natural key integrity (fail build if violated) ─────────────

CREATE TEMP TABLE _integrity_violations AS
SELECT node_id, 'missing_manifest' AS reason
FROM ops.graph_nodes n
WHERE n.repo_slug IS NOT NULL AND n.commit_sha IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM orbit._orbit_manifest m
    WHERE m.repo_slug = n.repo_slug AND m.commit_sha = n.commit_sha
  )
UNION ALL
SELECT node_id, 'missing_gl_file'
FROM ops.graph_nodes n
WHERE n.repo_slug IS NOT NULL AND n.commit_sha IS NOT NULL AND n.file_path IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM orbit.gl_file f
    WHERE f.repo_slug = n.repo_slug AND f.commit_sha = n.commit_sha AND f.path = n.file_path
  )
UNION ALL
SELECT node_id, 'missing_gl_definition'
FROM ops.graph_nodes n
WHERE n.repo_slug IS NOT NULL AND n.commit_sha IS NOT NULL AND n.symbol_fqn IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM orbit.gl_definition d
    WHERE d.repo_slug = n.repo_slug AND d.commit_sha = n.commit_sha AND d.fqn = n.symbol_fqn
  );

SELECT CASE
  WHEN (SELECT COUNT(*) FROM _integrity_violations) = 0 THEN 'cross_schema_integrity_ok'
  ELSE CAST((1 / 0) AS VARCHAR)
END AS integrity_gate;

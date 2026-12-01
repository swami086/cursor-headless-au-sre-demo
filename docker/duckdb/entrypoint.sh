#!/usr/bin/env bash
# Cloud Run has no TTY. duckdb -serve exits when stdin closes; keep stdin open.
set -euo pipefail

export DUCKDB_EXTENSION_DIRECTORY="${DUCKDB_EXTENSION_DIRECTORY:-/opt/duckdb/extensions}"
export HOME="${HOME:-/var/lib/duckdb}"

# Hold stdin open so -serve does not EOF-exit; forward signals to duckdb.
tail -f /dev/null | exec duckdb -unsigned -readonly \
  -init /etc/duckdb/init.sql \
  /data/context_graph.duckdb \
  -serve

-- DuckDB Quack foreground serve configuration (loaded via duckdb -init).
SET extension_directory = '/opt/duckdb/extensions';
SET autoinstall_known_extensions = false;
SET force_mbedtls_unsafe = true;
LOAD quack;
.serve_command "CALL quack_serve('quack://0.0.0.0:9494', token := 'sre-demo-quack-token', disable_ssl := true, allow_other_hostname := true)"

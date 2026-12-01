# VM Git tracking

`cursor-headless-au:/opt/sre-standard-agent-demo` is the working tree for the private repository `swami086/cursor-headless-au-sre-demo`.

`sre-vm-git-sync.timer` starts `sre-vm-git-sync.service` on a 5 minute cadence. The service runs `/usr/local/bin/sre-vm-git-sync`, which commits local changes and pushes `main` to `origin`.

The workstation mirror lives at `sre-standard-agent-demo/.cache/repos/cursor-headless-au-sre-demo`. `scripts/sync-vm-torbit.sh` fetches `main` and runs `orbit index` into `sre-standard-agent-demo/.cache/torbit-code.duckdb` so Torbit MCP can read this tree.

`.env`, `data/runtime_state.sqlite`, and the other runtime and credential paths in `.gitignore` stay untracked. The pre-commit hook rejects staged secret or database files and high-confidence secret strings.

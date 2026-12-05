# AGENTS.md: compute-kit

The Compute Kit deploys Spark Connect 4.1 with the Delta Lake and Unity Catalog connectors on a Linux host with Docker Compose. Boathouse reaches it as a compute target. The rules in the [root AGENTS.md](../AGENTS.md) also apply.

## Commands

```bash
bash -n deploy.sh                          # syntax check
shellcheck deploy.sh spark-connect         # lint, if shellcheck is installed
docker compose -f compose.yaml config -q   # validate the Compose file
bash deploy.sh --local                     # deploy on this machine (changes Docker state, ask first)
```

## Files

| File | Purpose |
| --- | --- |
| `deploy.sh` | Copies the kit to `~/.local/share/boathouse-compute` on the target and runs Compose. Keeps the remote `.env` and data directory. |
| `compose.yaml` | Spark Connect service. Binds to the host loopback interface. |
| `spark-connect` | Container entry point. Selects the connector profile (`LAKEHOUSE_UC_CONNECTOR`), checks jar hashes and starts Spark Connect. |
| `conf/` | Created by `deploy.sh` on the target. Mounted read-only for extra Spark configuration. |
| `env.example` | Documented settings without secret values. |

## Boundaries

### ✅ Always

- Keep the Spark Connect port bound to `127.0.0.1`. Remote access goes through an SSH tunnel or an authenticated gateway.
- Keep `deploy.sh` idempotent: a second run must not lose the remote `.env` or data.
- Pin image tags and connector versions. Verify downloaded jars with a SHA-256 hash. Update `README.md` when versions change.
- Use `set -euo pipefail` and quote every variable in shell scripts.

### ⚠️ Ask first

- Running `deploy.sh` against any host, including `--local`.
- Changing exposed ports, network mode or volume paths.
- Changing the default connector profile.

### 🚫 Never

- Never put credentials, keys or host names in committed files. Use `.env` on the target host.
- Never open Spark RPC or UI ports to a public interface.
- Never disable SSH host key verification.

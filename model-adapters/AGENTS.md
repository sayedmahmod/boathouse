# AGENTS.md: model-adapters

A model adapter is an executable that connects Boathouse to a model engine or command-line tool. It reads one JSON request from stdin and writes JSON Lines events to stdout. The rules in the [root AGENTS.md](../AGENTS.md) also apply.

Read [PROTOCOL.md](PROTOCOL.md) and [protocol.schema.json](protocol.schema.json) before you write code. The reference consumer is `backend/app/provider_connections.py`.

## Commands

```bash
python3 example.py < request.json                    # run the offline example with a request from PROTOCOL.md
python3 -m json.tool protocol.schema.json > /dev/null # validate the schema file
uvx ruff@0.14.0 check .                               # lint Python adapters
```

## Workflow for a new adapter

1. Copy the structure of `example.py`. Run it once with the request from `PROTOCOL.md`.
2. Use the exact protocol identifier `lakehouse.model.v1`.
3. Validate the requested model against the models the adapter supports.
4. Emit progress events, then exactly one terminal event per request.
5. Add a no-network test fixture. Test success, unsupported model, malformed input and provider error.
6. Document prerequisites, supported upstream model IDs, runtime dependencies and environment variable names, without secret values.

## Boundaries

### ✅ Always

- Treat the prompt as data. Pass it to subprocesses as an argument vector element or on stdin.
- Keep provider-specific code inside the adapter.
- Exit with a terminal error event, not a stack trace, for expected failures.

### ⚠️ Ask first

- Changes to `PROTOCOL.md` or `protocol.schema.json`. They are a public contract.
- Adapters that need network access in their tests.

### 🚫 Never

- Never interpret a prompt as a shell command, and never use `shell=True`.
- Never write tokens, credentials or sensitive diagnostics into events or logs.
- Never install an adapter manifest on a host for the user. A host operator installs each trusted adapter in `LAKEHOUSE_ADAPTER_DIR`.

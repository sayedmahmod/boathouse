# Integrations

Boathouse connects to external model providers, local AI command-line tools and additional Spark compute. All integrations are configured in **Settings** by an administrator.

## Model providers

**Settings → Model providers** adds OpenRouter, OpenAI, Anthropic, Gemini, Groq, Mistral, Ollama, or any endpoint that is compatible with Chat Completions or Messages.

1. Add a provider connection and its credential.
2. Open **Models → External models** and register the upstream model IDs you want. Boathouse lists the available IDs when the provider exposes `/models`.
3. Use **Test model** to run a prompt.
4. Select a registered model in **Settings → AI assistant** to use it for SQL and notebook cell edits.

Credentials are encrypted at rest. See [governance and security](governance-and-security.md#secrets).

## Local AI command-line tools

The AI assistant can also edit cells through the Codex CLI or the Claude Code CLI. Boathouse uses the CLI installation and account of the user that runs the API process. Configure the paths with `LAKEHOUSE_AI_CODEX_BIN` and `LAKEHOUSE_AI_CLAUDE_BIN`. See [configuration](configuration.md#ai-assistant).

## Custom model adapters

Other local engines and CLIs connect through the model adapter protocol: an executable that reads one JSON request from stdin and writes JSON Lines to stdout.

- [Protocol specification](../model-adapters/PROTOCOL.md)
- [JSON Schema](../model-adapters/protocol.schema.json)
- [Offline example adapter](../model-adapters/example.py)

A host operator installs each adapter manifest in `LAKEHOUSE_ADAPTER_DIR`. The browser never sends a shell command. Install only adapters you trust.

## Compute targets

**Settings → Compute targets** adds Spark Connect endpoints next to the local stack:

| Target | Connection |
| --- | --- |
| Local Spark | `sc://127.0.0.1:15002` |
| SSH host | An OpenSSH host alias on the API host. Boathouse opens the tunnel. |
| AWS, Azure or Google Cloud VM | A private VM reached through SSH, Session Manager, Bastion or IAP. |
| Spark Connect gateway | `sc://HOST:443/;use_ssl=true` with a bearer credential. |

1. Deploy Spark Connect with the [Boathouse Compute Kit](../compute-kit/README.md), or use an existing endpoint.
2. Add the target and select **Test**.
3. Select the target per tab in the SQL editor, or choose **Make default** to route SQL, jobs and notebooks there.

Cloud credentials and SSH keys stay in the provider CLI, the SSH agent or the host identity. Boathouse stores only the endpoint or the SSH alias, and optionally a gateway token.

## Unity Catalog connection

**Settings → Unity Catalog** connects the same metadata service to the Boathouse API and to the Spark driver, with separate network addresses when needed. The driver and executors also need network and credential access to the underlying storage.

## Notebook and dashboard files

| Format | Direction |
| --- | --- |
| IPython notebook (`.ipynb`) | Export |
| Databricks notebook source format (`.py`, `.sql`) | Export, for file compatibility |
| Boathouse dashboard (`.lakehouse-dashboard.json`) | Export and import |

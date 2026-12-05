# Boathouse model adapter protocol v1

The workspace registers external text models under a provider connection and
an upstream model identifier. HTTP connections use OpenAI Chat Completions
or Anthropic Messages. Codex and Claude Code use their authenticated local
CLIs. Other local engines and CLIs can implement the following executable
protocol on the workspace API host. The wire messages and manifest also have a
[JSON Schema](protocol.schema.json).

## Install

Create an executable wrapper and put a manifest named `your-adapter.json`
in `backend/data/adapters/` (or `LAKEHOUSE_ADAPTER_DIR`). Protect the
directory and executable from writes by untrusted users. The manifest filename
stem is its stable adapter ID. The workspace runs the executable using
the workspace API account, with the working directory set to the executable’s
directory. Install code you trust. The Settings connection selects a
manifest and never accepts a shell command from the browser.

```json
{
  "protocol": "lakehouse.model.v1",
  "name": "Example local model",
  "argv": ["/srv/lakehouse/adapters/example.py"],
  "env": [],
  "models": ["example-text"]
}
```

`argv[0]` must be an absolute executable path. The rest of `argv` is static.
There is no shell expansion. The child receives PATH, LANG, LC_ALL and the
environment variable names explicitly listed in `env`. Use that list for
provider credentials if your wrapper needs them. `models` is an optional
array of upstream IDs advertised in the registration picker. API-compatible
providers use their `GET /models` endpoint where available.

## Request

One invocation handles one request. The workspace writes exactly one
UTF-8 JSON object and a newline to stdin, then closes stdin.

```json
{"protocol":"lakehouse.model.v1","type":"generate","model":"example-text","prompt":"Return OK."}
```

Treat `prompt` as data. Use the requested `model` to select an engine
or reject IDs outside your adapter’s supported set. Write progress diagnostics
to stderr. The workspace discards stderr so it cannot reach the browser or
the workspace log.

## Events

Stdout is UTF-8 JSON Lines. Every line carries the protocol version.
Send zero or more `delta` events and exactly one terminal event. Deltas are
append-only text fragments used for preview. `done.output` is the authoritative
complete text, even when deltas were emitted.

```json
{"protocol":"lakehouse.model.v1","type":"delta","text":"O"}
{"protocol":"lakehouse.model.v1","type":"done","output":"OK","usage":{"input_tokens":3,"output_tokens":1,"cached_input_tokens":0}}
```

An error terminates the stream. Its message appears in the workspace.
Supply a short error safe for users to read. A successful invocation exits 0.
A nonzero exit is valid only with an explicit error event.

```json
{"protocol":"lakehouse.model.v1","type":"error","message":"The requested model is unavailable"}
```

Events and terminal output must fit within 1 MiB per line, deltas total at
most 1 MiB, and at most 4,096 lines are accepted per request. The runtime
deadline comes from `LAKEHOUSE_AI_TIMEOUT`. Canceling a stream or exceeding
the deadline terminates the adapter process group. Fields added in v1 are
optional. Changes to required fields or event semantics get a new protocol
identifier. The protocol is for text generation and usage, in particular
its messages do not request the workspace to execute tools.

[OpenRouter Chat Completions](https://openrouter.ai/docs/api/api-reference/chat/send-chat-completion-request)
· [Anthropic Messages](https://platform.claude.com/docs/en/api/messages/create)
· [Codex CLI](https://developers.openai.com/codex/cli/reference)
· [Claude Code CLI](https://code.claude.com/docs/en/cli-reference)

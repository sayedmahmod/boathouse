"""Guarded AI edit pipeline, built as a LangGraph state graph.

    resolve_policy -> guard_input -> generate -> guard_output -> END
                                       ^              |
                                       +--- repair <--+  (rejected, repairable output)

Each node returns a partial state update. Nodes push progress to the client
through the graph's custom stream: model deltas, guardrail decisions and repair
attempts. A node that sets `result` ends the run.

The graph runs in-process and has no checkpointer. Tracing to hosted services
is switched off, so prompts and outputs stay inside the workspace.
"""
from __future__ import annotations

import os
import time
from typing import Any, TypedDict

# Prompts must never leave the workspace through a tracing integration.
os.environ["LANGSMITH_TRACING"] = "false"
os.environ["LANGCHAIN_TRACING_V2"] = "false"

from langgraph.config import get_stream_writer  # noqa: E402
from langgraph.graph import END, START, StateGraph  # noqa: E402

from . import ai, guardrails, provider_connections  # noqa: E402

_PLACEHOLDER_NOTE = (
    "Some values are hidden as placeholders like [[REDACTED:label:1]]. Keep every placeholder exactly as written "
    "where the value is needed. Never guess the hidden value."
)


class EditState(TypedDict, total=False):
    request: dict[str, Any]
    principal: dict | None
    require_bound_identity: bool
    actor: str
    provider: str
    model: str
    reasoning_effort: str
    policy: guardrails.Policy
    vault: guardrails.Vault
    base_prompt: str
    prompt: str
    attempts: int
    output: str
    usage: dict[str, Any]
    started: float
    findings: list[dict]
    input_decision: str
    output_decision: str
    feedback: str
    repair: bool
    result: dict[str, Any]


def _emit(event: dict) -> None:
    get_stream_writer()(event)


def _trail(state: EditState, **extra: Any) -> dict:
    policy = state.get("policy")
    return {
        **(policy.summary() if policy else {}),
        "input_decision": state.get("input_decision", "allow"),
        "output_decision": state.get("output_decision", "allow"),
        "repairs": state.get("attempts", 0),
        "findings": state.get("findings", []),
        **extra,
    }


def _error(state: EditState, message: str, **extra: Any) -> dict:
    return {"result": {"type": "error", "message": message, "usage": state.get("usage") or {},
                       "duration_ms": int((time.monotonic() - state["started"]) * 1000),
                       "guardrails": _trail(state, **extra)}}


def _complete_lines(text: str) -> str:
    """The part of streamed text that can be redacted safely: whole lines, and
    nothing from an unterminated private key block onwards."""
    ready = text[: text.rfind("\n") + 1]
    begin = ready.rfind("-----BEGIN")
    if begin != -1 and "-----END" not in ready[begin:]:
        ready = ready[:begin]
    return ready


def _blocking_message(findings: list[dict]) -> str:
    blocking = [f for f in findings if f["action"] == "block"]
    first = blocking[0] if blocking else findings[0]
    more = f" (and {len(blocking) - 1} more)" if len(blocking) > 1 else ""
    return f"Blocked by guardrail '{first['rule_name']}' in {first['ruleset_name']}: {first['message']}{more}"


# ---------------------------------------------------------------------- nodes


async def resolve_policy(state: EditState) -> dict:
    request = state["request"]
    try:
        identity = guardrails.resolve_identity(
            request["surface"] or "editor", request.get("identity_id", ""), state.get("principal"),
            require_bound=state.get("require_bound_identity", False),
        )
        policy = guardrails.build_policy(identity)
        guardrails.check_rate(policy)
        guardrails.check_model_allowed(policy, state["provider"], state["model"])
    except guardrails.PolicyError as exc:
        return _error(state, str(exc), status=exc.status)
    _emit({"type": "guardrail", "stage": "policy", **policy.summary()})
    return {"policy": policy, "vault": guardrails.Vault(), "attempts": 0, "findings": []}


async def guard_input(state: EditState) -> dict:
    request, policy, vault = state["request"], state["policy"], state["vault"]
    language = request.get("language") or "text"
    source = request.get("source", "")
    reports = [
        guardrails.evaluate(request.get("instruction", ""), stage="input", language="text", policy=policy,
                            field_name="instruction", vault=vault),
        guardrails.evaluate(source, stage="input", language=language, policy=policy, field_name="source", vault=vault),
    ]
    tables = request.get("tables") or []
    if tables:
        reports.append(guardrails.evaluate("\n".join(tables), stage="input", language="text", policy=policy,
                                           field_name="tables", vault=vault))
    decision = guardrails.combine(reports)
    findings = [f for r in reports for f in r.findings]
    guardrails.record(actor=state["actor"], policy=policy, surface=request["surface"], stage="input", reports=reports,
                      provider=state["provider"], model=state["model"])
    _emit({"type": "guardrail", "stage": "input", "decision": decision, "enforced": policy.enforced,
           "findings": findings, "redacted": len(vault.values)})
    update: dict[str, Any] = {"findings": findings, "input_decision": decision}
    if any(r.blocked for r in reports):
        return {**update, **_error({**state, **update}, _blocking_message(findings))}

    selection = request.get("selection")
    source_report = reports[1]
    if selection and selection.get("end", 0) > selection.get("start", 0):
        selection = {"start": source_report.map_offset(selection["start"]), "end": source_report.map_offset(selection["end"])}
    tables_out = reports[2].text.split("\n") if tables else None
    instructions = policy.instructions
    if vault.values:
        instructions = f"{instructions}\n{_PLACEHOLDER_NOTE}".strip()
    prompt = ai.build_prompt(source=source_report.text, language=language, instruction=reports[0].text, selection=selection,
                             available_tables=tables_out, role_instructions=instructions)
    return {**update, "base_prompt": prompt, "prompt": prompt}


async def generate(state: EditState) -> dict:
    policy = state["policy"]
    language = state["request"].get("language") or "text"
    stream = policy.output_stream() if state.get("attempts", 0) == 0 else "none"
    shown = ""
    connection = provider_connections.connection(state["provider"])
    if not connection:
        return _error(state, "Select an available model in Settings")
    usage = dict(state.get("usage") or {})
    output = ""
    async for event in provider_connections.generate(connection, state["model"], state["prompt"], state["reasoning_effort"]):
        kind = event.get("type")
        if kind == "delta" and stream == "raw":
            _emit(event)
        elif kind == "delta" and stream == "redacted":
            output += str(event.get("text") or "")
            ready = _complete_lines(output)
            if len(ready) > len(shown):
                shown = ready
                preview = guardrails.evaluate(ready, stage="output", language=language, policy=policy).text
                if policy.restore_redactions:
                    preview = state["vault"].restore(preview)
                _emit({"type": "snapshot", "text": preview})
        elif kind == "error":
            return _error(state, str(event.get("message") or "The model failed"))
        elif kind == "done":
            output = ai.strip_fences(str(event.get("output") or "").strip())
            for key, value in (event.get("usage") or {}).items():
                if isinstance(value, int | float) and not isinstance(value, bool):
                    usage[key] = (usage.get(key) or 0) + value
    if not output:
        return _error(state, "The model returned nothing")
    return {"output": output, "usage": usage, "repair": False}


async def guard_output(state: EditState) -> dict:
    request, policy = state["request"], state["policy"]
    language = request.get("language") or "text"
    report = guardrails.evaluate(state["output"], stage="output", language=language, policy=policy, field_name="output")
    builtin = ai.validate_generated_output(language, state["output"])
    if builtin:
        report.findings.append({
            "rule_id": "spark-sql-wildcard", "rule_name": "Spark SQL table wildcard", "ruleset_id": "builtin",
            "ruleset_name": "Built-in checks", "kind": "builtin", "action": "block", "severity": "high", "label": "sql:wildcard",
            "detail": builtin, "message": builtin, "start": None, "end": None, "field": "output",
        })
        report.decision, report.enforced = "block", True
    attempt = state.get("attempts", 0)
    guardrails.record(actor=state["actor"], policy=policy, surface=request["surface"], stage="output", reports=[report],
                      provider=state["provider"], model=state["model"], attempt=attempt)
    findings = state.get("findings", []) + [{**f, "attempt": attempt} for f in report.findings]
    _emit({"type": "guardrail", "stage": "output", "decision": report.decision, "enforced": report.enforced,
           "findings": report.findings, "attempt": attempt})
    update: dict[str, Any] = {"findings": findings, "output_decision": report.decision}

    if report.blocked:
        blocking = [f for f in report.findings if f["action"] == "block"]
        repairable = all(f["kind"] == "builtin" or guardrails.RULE_TYPES[f["kind"]].repairable for f in blocking)
        if repairable and attempt < policy.max_repairs:
            notes = "\n".join(f"- {f['rule_name']}: {f['message']}" for f in blocking[:10])
            return {**update, "repair": True, "feedback": notes}
        return {**update, **_error({**state, **update}, _blocking_message(report.findings))}

    text = report.text
    if policy.restore_redactions:
        text = state["vault"].restore(text)
    merged = {**state, **update}
    return {**update, "result": {
        "type": "done", "output": text, "usage": state.get("usage") or {},
        "duration_ms": int((time.monotonic() - state["started"]) * 1000), "guardrails": _trail(merged),
    }}


async def repair(state: EditState) -> dict:
    attempts = state.get("attempts", 0) + 1
    _emit({"type": "guardrail", "stage": "repair", "attempt": attempts, "max_repairs": state["policy"].max_repairs})
    prompt = (
        f"{state['base_prompt']}\n\nYour previous answer was rejected by workspace guardrails:\n{state['feedback']}\n"
        "Return a corrected answer that satisfies every rule. Output only the new text."
    )
    return {"attempts": attempts, "prompt": prompt, "repair": False}


def _next(after: str):
    def route(state: EditState) -> str:
        if state.get("result"):
            return END
        if after == "guard_output":
            return "repair" if state.get("repair") else END
        return {"resolve_policy": "guard_input", "guard_input": "generate", "generate": "guard_output"}[after]
    return route


def build_graph():
    graph = StateGraph(EditState)
    for node in (resolve_policy, guard_input, generate, guard_output, repair):
        graph.add_node(node.__name__, node)
    graph.add_edge(START, "resolve_policy")
    graph.add_conditional_edges("resolve_policy", _next("resolve_policy"), ["guard_input", END])
    graph.add_conditional_edges("guard_input", _next("guard_input"), ["generate", END])
    graph.add_conditional_edges("generate", _next("generate"), ["guard_output", END])
    graph.add_conditional_edges("guard_output", _next("guard_output"), ["repair", END])
    graph.add_edge("repair", "generate")
    return graph.compile()


EDIT_GRAPH = build_graph()


def describe() -> dict:
    """Nodes and edges of the pipeline, for the guardrails page."""
    drawable = EDIT_GRAPH.get_graph()
    return {
        "nodes": [node_id for node_id in drawable.nodes],
        "edges": [{"source": e.source, "target": e.target, "conditional": e.conditional} for e in drawable.edges],
    }


async def run_edit(state: EditState):
    """Yield client events: custom stream events, then one final done or error."""
    state = {**state, "started": time.monotonic()}
    final: dict[str, Any] | None = None
    async for mode, chunk in EDIT_GRAPH.astream(state, stream_mode=["custom", "values"]):
        if mode == "custom":
            yield chunk
        elif mode == "values" and chunk.get("result"):
            final = chunk["result"]
    yield final or {"type": "error", "message": "The AI pipeline ended without a result"}

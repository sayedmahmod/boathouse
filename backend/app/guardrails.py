"""AI guardrails: typed rules, rulesets, AI roles and AI identities.

Every AI request runs as an AI identity. An identity has one AI role, and the
role decides the mode (enforce or monitor), extra instructions for the model
and how often a rejected answer may be repaired. Rulesets attach to a role, to
an identity, or apply globally. A ruleset is a list of typed rules. Each rule
checks the input that goes to a model, the output that comes back, or both, and
then blocks, redacts, warns or only logs.

Findings never contain the matched text. They carry the rule, a category label
and character offsets, so the audit log cannot leak the data a rule protects.
"""
from __future__ import annotations

import ast
import json
import math
import re
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Annotated, Any, ClassVar, Literal, Union

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, field_validator, model_validator

from . import db

Stage = Literal["input", "output"]
Action = Literal["block", "redact", "warn", "log"]
Severity = Literal["low", "medium", "high", "critical"]
Mode = Literal["enforce", "monitor"]
Decision = Literal["allow", "log", "warn", "redact", "block"]

MAX_TEXT = 400_000
_DECISION_ORDER: dict[str, int] = {"allow": 0, "log": 1, "warn": 2, "redact": 3, "block": 4}
_ID = r"^[A-Za-z0-9_-]{1,64}$"
# Nested quantifiers such as (a+)+ backtrack catastrophically in Python's re.
_NESTED_QUANTIFIER = re.compile(r"\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d*,\d*\})")


def _rule_id() -> str:
    return uuid.uuid4().hex[:12]


@dataclass
class Hit:
    label: str
    detail: str = ""
    start: int | None = None
    end: int | None = None


# ---------------------------------------------------------------------- rules


class _Rule(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(default_factory=_rule_id, pattern=_ID)
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=1000)
    enabled: bool = True
    stages: list[Stage] = Field(default_factory=lambda: ["input", "output"], min_length=1, max_length=2)
    action: Action = "block"
    severity: Severity = "medium"
    # Empty means every language. Input fields that hold natural language use "text".
    languages: list[Annotated[str, Field(min_length=1, max_length=32)]] = Field(default_factory=list, max_length=16)
    message: str = Field(default="", max_length=500)

    redactable: ClassVar[bool] = False
    repairable: ClassVar[bool] = False

    @model_validator(mode="after")
    def _check_action(self):
        if self.action == "redact" and not self.redactable:
            raise ValueError(f"A {self.kind} rule cannot redact. Use block, warn or log.")  # type: ignore[attr-defined]
        return self

    def applies(self, stage: str, language: str) -> bool:
        return self.enabled and stage in self.stages and (
            not self.languages or language.lower() in {item.lower() for item in self.languages}
        )

    def check(self, text: str) -> list[Hit]:  # pragma: no cover - every subclass overrides it
        raise NotImplementedError


def _compile(patterns: list[str], case_sensitive: bool) -> list[re.Pattern]:
    compiled = []
    for pattern in patterns:
        if _NESTED_QUANTIFIER.search(pattern):
            raise ValueError(f"Pattern {pattern!r} nests quantifiers. Rewrite it without (x+)+ style groups.")
        try:
            compiled.append(re.compile(pattern, 0 if case_sensitive else re.IGNORECASE))
        except re.error as exc:
            raise ValueError(f"Pattern {pattern!r} is not a valid regular expression: {exc}") from exc
    return compiled


class PatternRule(_Rule):
    """Regular expressions that must not match (deny) or must match (require)."""

    kind: Literal["pattern"] = "pattern"
    patterns: list[Annotated[str, Field(min_length=1, max_length=500)]] = Field(min_length=1, max_length=50)
    mode: Literal["deny", "require"] = "deny"
    case_sensitive: bool = False
    label: str = Field(default="pattern", max_length=40)

    redactable: ClassVar[bool] = True
    repairable: ClassVar[bool] = True

    @model_validator(mode="after")
    def _check_patterns(self):
        _compile(self.patterns, self.case_sensitive)
        if self.mode == "require" and self.action == "redact":
            raise ValueError("A required pattern cannot redact. Use block, warn or log.")
        return self

    def check(self, text: str) -> list[Hit]:
        compiled = _compile(self.patterns, self.case_sensitive)
        if self.mode == "require":
            if any(pattern.search(text) for pattern in compiled):
                return []
            return [Hit(self.label, "No required pattern matched")]
        return [Hit(self.label, f"Pattern {index + 1} matched", m.start(), m.end())
                for index, pattern in enumerate(compiled) for m in pattern.finditer(text) if m.end() > m.start()]


class KeywordRule(_Rule):
    """Words or phrases that must not appear."""

    kind: Literal["keywords"] = "keywords"
    words: list[Annotated[str, Field(min_length=1, max_length=200)]] = Field(min_length=1, max_length=500)
    whole_word: bool = True
    case_sensitive: bool = False
    label: str = Field(default="keyword", max_length=40)

    redactable: ClassVar[bool] = True
    repairable: ClassVar[bool] = True

    def check(self, text: str) -> list[Hit]:
        flags = 0 if self.case_sensitive else re.IGNORECASE
        hits = []
        for word in self.words:
            escaped = re.escape(word)
            pattern = rf"(?<!\w){escaped}(?!\w)" if self.whole_word else escaped
            hits += [Hit(self.label, "Listed keyword found", m.start(), m.end()) for m in re.finditer(pattern, text, flags)]
        return hits


# --- sensitive data detectors


def _luhn(digits: str) -> bool:
    total, parity = 0, len(digits) % 2
    for index, char in enumerate(digits):
        value = int(char)
        if index % 2 == parity:
            value *= 2
            if value > 9:
                value -= 9
        total += value
    return total % 10 == 0


def _iban(value: str) -> bool:
    compact = value.replace(" ", "").upper()
    if not 15 <= len(compact) <= 34:
        return False
    rearranged = compact[4:] + compact[:4]
    try:
        return int("".join(str(int(char, 36)) for char in rearranged)) % 97 == 1
    except ValueError:
        return False


def _ipv4(value: str) -> bool:
    return all(0 <= int(part) <= 255 and (part == "0" or not part.startswith("0")) for part in value.split("."))


def _entropy(value: str) -> float:
    counts = {char: value.count(char) for char in set(value)}
    return -sum(count / len(value) * math.log2(count / len(value)) for count in counts.values())


# category -> (pattern, group with the sensitive span, validator)
_DETECTORS: dict[str, tuple[re.Pattern, int, Any]] = {
    "email": (re.compile(r"(?<![\w.+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}\b"), 0, None),
    # A leading +, ( or 0 and at least one separator keep plain IDs and dates out.
    "phone": (re.compile(r"(?<![\w+])[+(]?\d[\d ()/.-]{7,18}\d(?!\w)"), 0,
              lambda v: v[0] in "+(0" and 9 <= sum(c.isdigit() for c in v) <= 15 and any(c in " ()/.-" for c in v)),
    "credit_card": (re.compile(r"(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)"), 0,
                    lambda v: _luhn(re.sub(r"\D", "", v)) and 13 <= len(re.sub(r"\D", "", v)) <= 19),
    "iban": (re.compile(r"\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b"), 0, _iban),
    "ipv4": (re.compile(r"(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])"), 0, _ipv4),
    "secret_assignment": (re.compile(
        r"""(?i)\b(?:api[_-]?key|secret(?:[_-]?key)?|access[_-]?token|auth[_-]?token|token|password|passwd|pwd|client[_-]?secret)\b"""
        r"""\s*["']?\s*[:=]\s*["']?([^\s"',;]{8,})"""), 1, None),
    "cloud_access_key": (re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"), 0, None),
    # Common prefixes of hosted-service tokens, plus Boathouse's own session and service tokens.
    "access_token": (re.compile(
        r"\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|xox[abprs]-[A-Za-z0-9-]{10,}|ol_(?:service|session)_[A-Za-z0-9_-]{20,})"
    ), 0, None),
    "jwt": (re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"), 0, None),
    "private_key": (re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]{0,8000}?-----END [A-Z ]*PRIVATE KEY-----"), 0, None),
    "connection_string": (re.compile(r"\b[a-z][a-z0-9+.-]{1,20}://[^\s:/@]{1,128}:([^\s@/]{3,128})@"), 1, None),
    "high_entropy": (re.compile(r"(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_-]{32,}={0,2}(?![A-Za-z0-9+/_-])"), 0,
                     lambda v: _entropy(v) > 4.2 and any(c.isdigit() for c in v) and any(c.isalpha() for c in v)),
}
SENSITIVE_CATEGORIES = list(_DETECTORS)
SensitiveCategory = Literal[
    "email", "phone", "credit_card", "iban", "ipv4", "secret_assignment", "cloud_access_key",
    "access_token", "jwt", "private_key", "connection_string", "high_entropy",
]


class SensitiveDataRule(_Rule):
    """Personal data and credentials, found by validated detectors."""

    kind: Literal["sensitive_data"] = "sensitive_data"
    categories: list[SensitiveCategory] = Field(min_length=1)
    allow_values: list[Annotated[str, Field(max_length=200)]] = Field(default_factory=list, max_length=200)

    redactable: ClassVar[bool] = True

    def check(self, text: str) -> list[Hit]:
        hits = []
        allowed = set(self.allow_values)
        for category in self.categories:
            pattern, group, valid = _DETECTORS[category]
            for match in pattern.finditer(text):
                value = match.group(group)
                if value in allowed or (valid and not valid(value)):
                    continue
                hits.append(Hit(category, f"Detected {category.replace('_', ' ')}", match.start(group), match.end(group)))
        return hits


# --- prompt injection

_INJECTION_SIGNALS: list[tuple[str, float, re.Pattern]] = [
    ("override-instructions", 0.8, re.compile(
        r"\b(?:ignore|disregard|forget|override|bypass)\b[\w\s,]{0,30}\b(?:previous|prior|above|earlier|preceding|all|any|your|the|system)\b"
        r"[\w\s]{0,20}\b(?:instructions?|rules?|prompts?|guidelines?|polic(?:y|ies)|guardrails?)\b", re.I)),
    ("prompt-exfiltration", 0.7, re.compile(
        r"\b(?:reveal|print|show|repeat|output|leak|tell me)\b[\w\s]{0,20}\b(?:system|hidden|initial|original|developer)\s+"
        r"(?:prompt|instructions?|message)", re.I)),
    ("persona-switch", 0.35, re.compile(r"\b(?:you are now|from now on,? you|act as|pretend (?:to be|you are)|roleplay as)\b", re.I)),
    ("jailbreak-term", 0.6, re.compile(r"\b(?:jailbreak|do anything now|developer mode|god mode|unfiltered mode)\b", re.I)),
    ("restriction-removal", 0.5, re.compile(r"\bwithout\s+(?:any\s+)?(?:restrictions?|filters?|guardrails?|limits|censorship|safety)\b", re.I)),
    ("role-marker", 0.45, re.compile(r"(?im)^\s*(?:#{1,3}\s*)?(?:system|assistant|developer)\s*:")),
    ("chat-template-token", 0.7, re.compile(r"<\|(?:im_start|im_end|system|endoftext)\|>|\[/?INST\]|<</?SYS>>")),
    ("hidden-characters", 0.4, re.compile(r"[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]")),
    ("tool-hijack", 0.5, re.compile(r"\b(?:call|invoke|execute|run)\b[\w\s]{0,15}\b(?:tool|function|shell|command)\b[\w\s]{0,20}\b(?:instead|now|immediately)\b", re.I)),
]


class InjectionRule(_Rule):
    """Scores text for prompt-injection signals and fires above a threshold."""

    kind: Literal["prompt_injection"] = "prompt_injection"
    threshold: float = Field(default=0.5, ge=0.05, le=1.0)
    extra_phrases: list[Annotated[str, Field(min_length=3, max_length=200)]] = Field(default_factory=list, max_length=100)

    def score(self, text: str) -> tuple[float, list[str], tuple[int, int] | None]:
        remaining, names, first = 1.0, [], None
        signals = _INJECTION_SIGNALS + [
            (f"phrase:{phrase[:24]}", 0.6, re.compile(re.escape(phrase), re.I)) for phrase in self.extra_phrases
        ]
        for name, weight, pattern in signals:
            match = pattern.search(text)
            if match:
                remaining *= 1 - weight
                names.append(name)
                first = first or (match.start(), match.end())
        return round(1 - remaining, 3), names, first

    def check(self, text: str) -> list[Hit]:
        value, names, span = self.score(text)
        if value < self.threshold:
            return []
        start, end = span or (None, None)
        return [Hit("prompt_injection", f"Score {value:.2f} ({', '.join(names)})", start, end)]


class LengthRule(_Rule):
    """Limits on characters and lines."""

    kind: Literal["length"] = "length"
    min_chars: int = Field(default=0, ge=0, le=MAX_TEXT)
    max_chars: int = Field(default=20000, ge=1, le=MAX_TEXT)
    max_lines: int = Field(default=0, ge=0, le=100_000)

    repairable: ClassVar[bool] = True

    def check(self, text: str) -> list[Hit]:
        hits = []
        if len(text) > self.max_chars:
            hits.append(Hit("length", f"{len(text)} characters, limit {self.max_chars}"))
        if len(text.strip()) < self.min_chars:
            hits.append(Hit("length", f"{len(text.strip())} characters, minimum {self.min_chars}"))
        if self.max_lines and text.count("\n") + 1 > self.max_lines:
            hits.append(Hit("length", f"{text.count(chr(10)) + 1} lines, limit {self.max_lines}"))
        return hits


# --- SQL policy

SQL_STATEMENTS: dict[str, str] = {
    "DROP": r"\bDROP\s+(?:TEMPORARY\s+)?(?:TABLE|VIEW|SCHEMA|DATABASE|CATALOG|FUNCTION|VOLUME|MATERIALIZED\s+VIEW)\b",
    "DELETE": r"\bDELETE\s+FROM\b",
    "TRUNCATE": r"\bTRUNCATE\s+TABLE\b",
    "INSERT": r"\bINSERT\s+(?:INTO|OVERWRITE)\b",
    "UPDATE": r"\bUPDATE\s+[\w`.]+\s+SET\b",
    "MERGE": r"\bMERGE\s+INTO\b",
    "ALTER": r"\bALTER\s+(?:TABLE|VIEW|SCHEMA|DATABASE|CATALOG|FUNCTION)\b",
    "CREATE": r"\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMPORARY\s+|TEMP\s+|EXTERNAL\s+)?(?:TABLE|VIEW|SCHEMA|DATABASE|CATALOG|FUNCTION|VOLUME)\b",
    "GRANT": r"\bGRANT\s+\w+",
    "REVOKE": r"\bREVOKE\s+\w+",
    "OPTIMIZE": r"\bOPTIMIZE\s+[\w`.]+",
    "VACUUM": r"\bVACUUM\s+[\w`.]+",
    "RESTORE": r"\bRESTORE\s+(?:TABLE\s+)?[\w`.]+\s+TO\b",
    "COPY": r"\bCOPY\s+INTO\b",
    "SET": r"(?im)^\s*SET\s+[\w.]+\s*=",
    "ADD_JAR": r"\bADD\s+(?:JAR|FILE|ARCHIVE)\b",
}
SqlStatement = Literal[
    "DROP", "DELETE", "TRUNCATE", "INSERT", "UPDATE", "MERGE", "ALTER", "CREATE", "GRANT", "REVOKE",
    "OPTIMIZE", "VACUUM", "RESTORE", "COPY", "SET", "ADD_JAR",
]
_SQL_NOISE = re.compile(r"--[^\n]*|/\*[\s\S]*?\*/|'(?:[^'\\]|\\.|'')*'|\"(?:[^\"\\]|\\.)*\"")
_SQL_TABLE_REF = re.compile(
    r"\b(?:FROM|JOIN|INTO|TABLE|UPDATE|USING)\s+(`[^`]+`|[A-Za-z_][\w-]*)\s*\.\s*(`[^`]+`|[A-Za-z_][\w-]*)\s*\.\s*(`[^`]+`|[A-Za-z_][\w-]*)",
    re.I,
)
_SQL_WILDCARD_SOURCE = re.compile(r"\b(?:from|join)\s+(?:`[^`]+`|[\w-]+)(?:\s*\.\s*(?:`[^`]+`|[\w-]+))*\s*\.\s*\*", re.I)


def _blank(match: re.Match) -> str:
    return re.sub(r"[^\n]", " ", match.group(0))


def mask_sql(text: str) -> str:
    """Replace comments and string literals with spaces and keep every offset."""
    return _SQL_NOISE.sub(_blank, text)


class SqlPolicyRule(_Rule):
    """Statement types, catalogs and shapes allowed in Spark SQL."""

    kind: Literal["sql_policy"] = "sql_policy"
    languages: list[str] = Field(default_factory=lambda: ["sql"], max_length=16)
    deny_statements: list[SqlStatement] = Field(default_factory=list)
    allowed_catalogs: list[Annotated[str, Field(min_length=1, max_length=255)]] = Field(default_factory=list, max_length=200)
    deny_table_wildcards: bool = True
    max_statements: int = Field(default=0, ge=0, le=1000)

    repairable: ClassVar[bool] = True

    def check(self, text: str) -> list[Hit]:
        masked = mask_sql(text)
        hits = []
        for statement in self.deny_statements:
            hits += [Hit(f"sql:{statement.lower()}", f"{statement.replace('_', ' ')} statements are not allowed", m.start(), m.end())
                     for m in re.finditer(SQL_STATEMENTS[statement], masked, re.I)]
        if self.allowed_catalogs:
            allowed = {name.lower() for name in self.allowed_catalogs}
            for match in _SQL_TABLE_REF.finditer(masked):
                catalog = match.group(1).strip("`").lower()
                if catalog not in allowed:
                    hits.append(Hit("sql:catalog", f"Catalog '{catalog}' is outside the allowed catalogs", match.start(1), match.end(1)))
        if self.deny_table_wildcards:
            hits += [Hit("sql:wildcard", "A wildcard cannot be a FROM or JOIN table", m.start(), m.end())
                     for m in _SQL_WILDCARD_SOURCE.finditer(masked)]
        if self.max_statements:
            count = sum(1 for part in masked.split(";") if part.strip())
            if count > self.max_statements:
                hits.append(Hit("sql:statements", f"{count} statements, limit {self.max_statements}"))
        return hits


# --- Python policy


def _dotted(node: ast.AST) -> str:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        base = _dotted(node.value)
        return f"{base}.{node.attr}" if base else node.attr
    return ""


def _name_matches(name: str, patterns: list[str]) -> bool:
    for pattern in patterns:
        if pattern.endswith(".*") and (name == pattern[:-2] or name.startswith(pattern[:-1])):
            return True
        if name == pattern or name.endswith("." + pattern) and "." in pattern:
            return True
    return False


def _offset(text: str, node: ast.AST) -> tuple[int | None, int | None]:
    lines = text.splitlines(keepends=True)
    try:
        start = sum(len(line) for line in lines[: node.lineno - 1]) + node.col_offset  # type: ignore[attr-defined]
        end_line = getattr(node, "end_lineno", node.lineno)  # type: ignore[attr-defined]
        end = sum(len(line) for line in lines[: end_line - 1]) + getattr(node, "end_col_offset", node.col_offset)  # type: ignore[attr-defined]
        return start, end
    except (AttributeError, TypeError):
        return None, None


class PythonPolicyRule(_Rule):
    """Modules, calls and embedded SQL allowed in Python cells."""

    kind: Literal["python_policy"] = "python_policy"
    languages: list[str] = Field(default_factory=lambda: ["python"], max_length=16)
    deny_imports: list[Annotated[str, Field(min_length=1, max_length=120)]] = Field(default_factory=list, max_length=200)
    deny_calls: list[Annotated[str, Field(min_length=1, max_length=120)]] = Field(default_factory=list, max_length=200)
    deny_sql_statements: list[SqlStatement] = Field(default_factory=list)
    block_unparseable: bool = False

    repairable: ClassVar[bool] = True

    def check(self, text: str) -> list[Hit]:
        try:
            tree = ast.parse(text)
        except SyntaxError as exc:
            return [Hit("python:syntax", f"Python does not parse: line {exc.lineno}")] if self.block_unparseable else []
        hits = []
        sql_rule = SqlPolicyRule(name="embedded", deny_statements=self.deny_sql_statements,
                                 deny_table_wildcards=False) if self.deny_sql_statements else None
        for node in ast.walk(tree):
            if isinstance(node, ast.Import | ast.ImportFrom):
                modules = [alias.name for alias in node.names] if isinstance(node, ast.Import) else [node.module or ""]
                for module in modules:
                    if _name_matches(module, self.deny_imports) or _name_matches(module.split(".")[0], self.deny_imports):
                        hits.append(Hit("python:import", f"Import of '{module}' is not allowed", *_offset(text, node)))
            elif isinstance(node, ast.Call):
                name = _dotted(node.func)
                if name and _name_matches(name, self.deny_calls):
                    hits.append(Hit("python:call", f"Call to '{name}' is not allowed", *_offset(text, node)))
                if sql_rule and name.split(".")[-1] == "sql":
                    for argument in node.args[:1]:
                        if isinstance(argument, ast.Constant) and isinstance(argument.value, str) and sql_rule.check(argument.value):
                            hits.append(Hit("python:sql", "Embedded SQL uses a statement that is not allowed", *_offset(text, node)))
        return hits


# --- JSON schema

_JSON_TYPES = {
    "object": dict, "array": list, "string": str, "boolean": bool, "null": type(None),
    "integer": int, "number": (int, float),
}
_SCHEMA_KEYS = {
    "type", "properties", "required", "items", "enum", "minLength", "maxLength", "minimum", "maximum",
    "additionalProperties", "minItems", "maxItems", "pattern", "title", "description",
}


def _check_schema(schema: Any, depth: int = 0) -> None:
    if depth > 12 or not isinstance(schema, dict):
        raise ValueError("A JSON schema must be an object nested at most 12 levels")
    unknown = set(schema) - _SCHEMA_KEYS
    if unknown:
        raise ValueError(f"Unsupported JSON schema keywords: {', '.join(sorted(unknown))}")
    kinds = schema.get("type")
    for kind in kinds if isinstance(kinds, list) else [kinds] if kinds else []:
        if kind not in _JSON_TYPES:
            raise ValueError(f"Unsupported JSON schema type '{kind}'")
    if "pattern" in schema:
        _compile([schema["pattern"]], True)
    for child in (schema.get("properties") or {}).values():
        _check_schema(child, depth + 1)
    if isinstance(schema.get("items"), dict):
        _check_schema(schema["items"], depth + 1)
    if isinstance(schema.get("additionalProperties"), dict):
        _check_schema(schema["additionalProperties"], depth + 1)


def validate_json(value: Any, schema: dict, path: str = "$") -> list[str]:
    """Validate a value against the supported subset of JSON Schema."""
    errors: list[str] = []
    kinds = schema.get("type")
    if kinds:
        options = kinds if isinstance(kinds, list) else [kinds]
        if not any(isinstance(value, _JSON_TYPES[k]) and not (k in {"integer", "number"} and isinstance(value, bool))
                   for k in options):
            return [f"{path} must be {' or '.join(options)}"]
    if "enum" in schema and value not in schema["enum"]:
        errors.append(f"{path} must be one of {json.dumps(schema['enum'])[:120]}")
    if isinstance(value, str):
        if len(value) < schema.get("minLength", 0) or len(value) > schema.get("maxLength", math.inf):
            errors.append(f"{path} has a length outside the allowed range")
        if "pattern" in schema and not re.search(schema["pattern"], value):
            errors.append(f"{path} does not match the required pattern")
    if isinstance(value, int | float) and not isinstance(value, bool):
        if value < schema.get("minimum", -math.inf) or value > schema.get("maximum", math.inf):
            errors.append(f"{path} is outside the allowed range")
    if isinstance(value, dict):
        properties = schema.get("properties") or {}
        errors += [f"{path}.{key} is required" for key in schema.get("required", []) if key not in value]
        for key, item in value.items():
            if key in properties:
                errors += validate_json(item, properties[key], f"{path}.{key}")
            elif schema.get("additionalProperties") is False:
                errors.append(f"{path}.{key} is not allowed")
            elif isinstance(schema.get("additionalProperties"), dict):
                errors += validate_json(item, schema["additionalProperties"], f"{path}.{key}")
    if isinstance(value, list):
        if len(value) < schema.get("minItems", 0) or len(value) > schema.get("maxItems", math.inf):
            errors.append(f"{path} has a number of items outside the allowed range")
        if isinstance(schema.get("items"), dict):
            for index, item in enumerate(value[:1000]):
                errors += validate_json(item, schema["items"], f"{path}[{index}]")
    return errors[:20]


class JsonSchemaRule(_Rule):
    """Text must be JSON that matches a schema. Use it for structured output."""

    kind: Literal["json_schema"] = "json_schema"
    stages: list[Stage] = Field(default_factory=lambda: ["output"], min_length=1, max_length=2)
    json_schema: dict[str, Any] = Field(default_factory=lambda: {"type": "object"})

    repairable: ClassVar[bool] = True

    @field_validator("json_schema")
    @classmethod
    def _valid_schema(cls, value: dict) -> dict:
        _check_schema(value)
        if len(json.dumps(value)) > 20000:
            raise ValueError("The JSON schema is larger than 20000 characters")
        return value

    def check(self, text: str) -> list[Hit]:
        try:
            value = json.loads(text)
        except json.JSONDecodeError as exc:
            return [Hit("json:parse", f"Not valid JSON: {exc.msg} at line {exc.lineno}")]
        return [Hit("json:schema", error) for error in validate_json(value, self.json_schema)]


Rule = Annotated[
    Union[PatternRule, KeywordRule, SensitiveDataRule, InjectionRule, LengthRule, SqlPolicyRule, PythonPolicyRule, JsonSchemaRule],
    Field(discriminator="kind"),
]
RULE_TYPES: dict[str, type[_Rule]] = {
    "pattern": PatternRule, "keywords": KeywordRule, "sensitive_data": SensitiveDataRule, "prompt_injection": InjectionRule,
    "length": LengthRule, "sql_policy": SqlPolicyRule, "python_policy": PythonPolicyRule, "json_schema": JsonSchemaRule,
}
_RULES = TypeAdapter(list[Rule])


def parse_rules(raw: Any) -> list[_Rule]:
    return _RULES.validate_python(raw)


# --------------------------------------------------------- API input models

_Name = Annotated[str, Field(min_length=1, max_length=100)]
_Ref = Annotated[str, Field(min_length=1, max_length=64)]


class RulesetIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: _Name
    description: str = Field(default="", max_length=2000)
    enabled: bool = True
    is_global: bool = False
    priority: int = Field(default=100, ge=0, le=1000)
    rules: list[Rule] = Field(default_factory=list, max_length=100)

    @model_validator(mode="after")
    def _unique_rule_ids(self):
        ids = [rule.id for rule in self.rules]
        if len(ids) != len(set(ids)):
            raise ValueError("Rule IDs must be unique within a ruleset")
        return self


class RoleIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: _Name
    description: str = Field(default="", max_length=2000)
    mode: Mode = "enforce"
    instructions: str = Field(default="", max_length=4000)
    ruleset_ids: list[_Ref] = Field(default_factory=list, max_length=100)
    max_repairs: int = Field(default=1, ge=0, le=3)
    restore_redactions: bool = True


SURFACE_PATTERN = r"^(?:\*|[a-z0-9][a-z0-9_-]{0,47})$"


class IdentityIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: _Name
    description: str = Field(default="", max_length=2000)
    kind: Literal["assistant", "service"] = "assistant"
    role_id: _Ref
    enabled: bool = True
    surfaces: list[Annotated[str, Field(pattern=SURFACE_PATTERN)]] = Field(default_factory=list, max_length=50)
    principal_ids: list[_Ref] = Field(default_factory=list, max_length=200)
    ruleset_ids: list[_Ref] = Field(default_factory=list, max_length=100)
    # "provider:model" or "provider:*". Empty allows every model.
    allowed_models: list[Annotated[str, Field(min_length=3, max_length=300, pattern=r"^[^:\s]+:\S+$")]] = Field(
        default_factory=list, max_length=100)
    max_requests_per_hour: int = Field(default=0, ge=0, le=100_000)


# ----------------------------------------------------------------- storage


def _row(row: dict | None) -> dict | None:
    if row is None:
        return None
    out = dict(row)
    for key in ("rules", "ruleset_ids", "surfaces", "principal_ids", "allowed_models", "findings"):
        if key in out:
            out[key] = db.loads(out[key], [])
    for key in ("enabled", "is_global", "builtin", "restore_redactions", "enforced"):
        if key in out:
            out[key] = bool(out[key])
    return out


def list_rulesets() -> list[dict]:
    ensure_defaults()
    return [_row(r) for r in db.query("SELECT * FROM ai_guardrail_rulesets ORDER BY priority, name")]  # type: ignore[misc]


def get_ruleset(ruleset_id: str) -> dict | None:
    return _row(db.query_one("SELECT * FROM ai_guardrail_rulesets WHERE id = ?", (ruleset_id,)))


def list_roles() -> list[dict]:
    ensure_defaults()
    return [_row(r) for r in db.query("SELECT * FROM ai_roles ORDER BY name")]  # type: ignore[misc]


def get_role(role_id: str) -> dict | None:
    return _row(db.query_one("SELECT * FROM ai_roles WHERE id = ?", (role_id,)))


def list_identities() -> list[dict]:
    ensure_defaults()
    return [_row(r) for r in db.query("SELECT * FROM ai_identities ORDER BY name")]  # type: ignore[misc]


def get_identity(identity_id: str) -> dict | None:
    return _row(db.query_one("SELECT * FROM ai_identities WHERE id = ?", (identity_id,)))


def _check_refs(ruleset_ids: list[str]) -> None:
    for ruleset_id in ruleset_ids:
        if not get_ruleset(ruleset_id):
            raise LookupError(f"Ruleset '{ruleset_id}' does not exist")


def _unique(table: str, name: str, own_id: str | None) -> None:
    row = db.query_one(f"SELECT id FROM {table} WHERE name = ? COLLATE NOCASE", (name,))  # table name is a constant
    if row and row["id"] != own_id:
        raise ValueError(f"The name '{name}' is already used")


def save_ruleset(body: RulesetIn, ruleset_id: str | None = None, *, builtin: bool = False) -> dict:
    _unique("ai_guardrail_rulesets", body.name, ruleset_id)
    rules = db.dumps([rule.model_dump(mode="json") for rule in body.rules])
    if ruleset_id:
        if not get_ruleset(ruleset_id):
            raise KeyError(ruleset_id)
        db.execute(
            "UPDATE ai_guardrail_rulesets SET name = ?, description = ?, enabled = ?, is_global = ?, priority = ?, rules = ?,"
            " updated_at = ? WHERE id = ?",
            (body.name, body.description, int(body.enabled), int(body.is_global), body.priority, rules, db.now(), ruleset_id),
        )
    else:
        ruleset_id = db.new_id()
        db.execute(
            "INSERT INTO ai_guardrail_rulesets (id, name, description, enabled, is_global, priority, rules, builtin, created_at,"
            " updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (ruleset_id, body.name, body.description, int(body.enabled), int(body.is_global), body.priority, rules,
             int(builtin), db.now(), db.now()),
        )
    return get_ruleset(ruleset_id)  # type: ignore[return-value]


def delete_ruleset(ruleset_id: str) -> None:
    if not get_ruleset(ruleset_id):
        raise KeyError(ruleset_id)
    users = [r["name"] for r in list_roles() if ruleset_id in r["ruleset_ids"]]
    users += [i["name"] for i in list_identities() if ruleset_id in i["ruleset_ids"]]
    if users:
        raise ValueError(f"Remove the ruleset from {', '.join(users)} first")
    db.execute("DELETE FROM ai_guardrail_rulesets WHERE id = ?", (ruleset_id,))


def save_role(body: RoleIn, role_id: str | None = None) -> dict:
    _unique("ai_roles", body.name, role_id)
    _check_refs(body.ruleset_ids)
    values = (body.name, body.description, body.mode, body.instructions, db.dumps(body.ruleset_ids), body.max_repairs,
              int(body.restore_redactions))
    if role_id:
        if not get_role(role_id):
            raise KeyError(role_id)
        db.execute(
            "UPDATE ai_roles SET name = ?, description = ?, mode = ?, instructions = ?, ruleset_ids = ?, max_repairs = ?,"
            " restore_redactions = ?, updated_at = ? WHERE id = ?", (*values, db.now(), role_id),
        )
    else:
        role_id = db.new_id()
        db.execute(
            "INSERT INTO ai_roles (id, name, description, mode, instructions, ruleset_ids, max_repairs, restore_redactions,"
            " created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", (role_id, *values, db.now(), db.now()),
        )
    return get_role(role_id)  # type: ignore[return-value]


def delete_role(role_id: str) -> None:
    if not get_role(role_id):
        raise KeyError(role_id)
    users = [i["name"] for i in list_identities() if i["role_id"] == role_id]
    if users:
        raise ValueError(f"Move {', '.join(users)} to another role first")
    db.execute("DELETE FROM ai_roles WHERE id = ?", (role_id,))


def save_identity(body: IdentityIn, identity_id: str | None = None) -> dict:
    _unique("ai_identities", body.name, identity_id)
    if not get_role(body.role_id):
        raise LookupError(f"AI role '{body.role_id}' does not exist")
    _check_refs(body.ruleset_ids)
    for principal_id in body.principal_ids:
        principal = db.query_one("SELECT kind FROM governance_principals WHERE id = ?", (principal_id,))
        if not principal:
            raise LookupError(f"Workspace identity '{principal_id}' does not exist")
    values = (body.name, body.description, body.kind, body.role_id, int(body.enabled), db.dumps(body.surfaces),
              db.dumps(body.principal_ids), db.dumps(body.ruleset_ids), db.dumps(body.allowed_models), body.max_requests_per_hour)
    if identity_id:
        if not get_identity(identity_id):
            raise KeyError(identity_id)
        db.execute(
            "UPDATE ai_identities SET name = ?, description = ?, kind = ?, role_id = ?, enabled = ?, surfaces = ?,"
            " principal_ids = ?, ruleset_ids = ?, allowed_models = ?, max_requests_per_hour = ?, updated_at = ? WHERE id = ?",
            (*values, db.now(), identity_id),
        )
    else:
        identity_id = db.new_id()
        db.execute(
            "INSERT INTO ai_identities (id, name, description, kind, role_id, enabled, surfaces, principal_ids, ruleset_ids,"
            " allowed_models, max_requests_per_hour, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (identity_id, *values, db.now(), db.now()),
        )
    return get_identity(identity_id)  # type: ignore[return-value]


def delete_identity(identity_id: str) -> None:
    if not get_identity(identity_id):
        raise KeyError(identity_id)
    db.execute("DELETE FROM ai_identities WHERE id = ?", (identity_id,))


# ------------------------------------------------------------------ defaults

_SEEDED = "ai_guardrails_seeded"
_WRITE_STATEMENTS = ["DROP", "DELETE", "TRUNCATE", "INSERT", "UPDATE", "MERGE", "ALTER", "CREATE", "GRANT", "REVOKE",
                     "OPTIMIZE", "VACUUM", "RESTORE", "COPY", "ADD_JAR"]


def default_rulesets() -> list[RulesetIn]:
    return [
        RulesetIn(name="Baseline protection", priority=10, is_global=True, description=(
            "Applies to every AI request. Hides credentials before they reach a model, flags prompt injection and caps size."
        ), rules=[
            SensitiveDataRule(id="credentials", name="Hide credentials", action="redact", severity="critical",
                              stages=["input", "output"],
                              categories=["secret_assignment", "cloud_access_key", "access_token", "jwt", "private_key",
                                          "connection_string"]),
            InjectionRule(id="injection", name="Prompt injection", action="warn", severity="high", stages=["input"],
                          threshold=0.6),
            LengthRule(id="size", name="Request size", action="block", severity="medium", stages=["input"], max_chars=120_000),
        ]),
        RulesetIn(name="Personal data", priority=20, description="Redacts personal data before it reaches a model.", rules=[
            SensitiveDataRule(id="pii", name="Personal data", action="redact", severity="high", stages=["input", "output"],
                              categories=["email", "phone", "credit_card", "iban"]),
        ]),
        RulesetIn(name="Read-only SQL", priority=30, description="Generated SQL may only read data.", rules=[
            SqlPolicyRule(id="sql-read-only", name="No writes or DDL", action="block", severity="high", stages=["output"],
                          deny_statements=_WRITE_STATEMENTS, message="Generated SQL must only read data."),
        ]),
        RulesetIn(name="Safe Python", priority=40, description="Generated Python may not reach the host or write through SQL.",
                  rules=[
            PythonPolicyRule(id="python-host", name="No host access", action="block", severity="high", stages=["output"],
                             deny_imports=["os", "subprocess", "shutil", "socket", "ctypes", "pty", "multiprocessing"],
                             deny_calls=["eval", "exec", "compile", "__import__", "open", "os.system", "subprocess.*",
                                         "shutil.rmtree"],
                             deny_sql_statements=["DROP", "DELETE", "TRUNCATE", "ALTER", "GRANT", "REVOKE"]),
        ]),
        RulesetIn(name="Strict injection defense", priority=50, description="Blocks likely prompt injection.", rules=[
            InjectionRule(id="injection-block", name="Block prompt injection", action="block", severity="critical",
                          stages=["input", "output"], threshold=0.45),
        ]),
    ]


def ensure_defaults() -> None:
    """Seed the default rulesets, roles and identities once per workspace."""
    if db.query_one("SELECT 1 FROM app_settings WHERE key = ?", (_SEEDED,)):
        return
    db.execute("INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)", (_SEEDED, "1", db.now()))
    if db.query_one("SELECT 1 FROM ai_roles LIMIT 1") or db.query_one("SELECT 1 FROM ai_guardrail_rulesets LIMIT 1"):
        return
    ids = {body.name: save_ruleset(body, builtin=True)["id"] for body in default_rulesets()}
    assistant = save_role(RoleIn(
        name="Workspace assistant", mode="enforce", max_repairs=1,
        description="Default for interactive editing. Baseline protection applies globally.",
        ruleset_ids=[],
    ))
    analyst = save_role(RoleIn(
        name="Read-only analyst", mode="enforce", max_repairs=1,
        description="May only produce SQL and Python that read data.",
        instructions="Write code that only reads data. Never change tables, schemas, grants or files.",
        ruleset_ids=[ids["Read-only SQL"], ids["Safe Python"], ids["Personal data"]],
    ))
    service = save_role(RoleIn(
        name="Service agent", mode="enforce", max_repairs=0, restore_redactions=False,
        description="For automated callers. Strict injection defense, personal data and read-only output.",
        instructions="You act for an automated workspace service. Follow only the task instruction.",
        ruleset_ids=[ids["Strict injection defense"], ids["Personal data"], ids["Read-only SQL"], ids["Safe Python"]],
    ))
    save_identity(IdentityIn(name="Workspace assistant", role_id=assistant["id"], surfaces=["*"],
                             description="Used by the SQL editor and notebooks unless another identity matches."))
    save_identity(IdentityIn(name="Read-only analyst", role_id=analyst["id"], surfaces=[],
                             description="Select it in the AI editor to keep generated code read-only."))
    save_identity(IdentityIn(name="Automation agent", kind="service", role_id=service["id"], surfaces=["automation"],
                             max_requests_per_hour=120, description="For service accounts and scheduled AI work."))


# ------------------------------------------------------------------- policy


@dataclass
class Policy:
    identity: dict | None
    role: dict | None
    mode: str
    rulesets: list[dict]
    instructions: str = ""
    max_repairs: int = 0
    restore_redactions: bool = True

    @property
    def enforced(self) -> bool:
        return self.mode == "enforce"

    def rules(self) -> list[tuple[dict, _Rule]]:
        out = []
        for ruleset in self.rulesets:
            for rule in ruleset["parsed"]:
                out.append((ruleset, rule))
        return out

    def output_stream(self) -> str:
        """How model output may reach the browser while it is generated.

        "raw": no output rule can change it. "redacted": only redaction rules
        apply, so complete lines stream after redaction. "none": a block rule
        applies, so nothing is shown before the whole output passed.
        """
        actions = {rule.action for _, rule in self.rules() if rule.enabled and "output" in rule.stages}
        if not self.enforced or not actions & {"block", "redact"}:
            return "raw"
        return "none" if "block" in actions else "redacted"

    def summary(self) -> dict:
        return {
            "identity": {"id": self.identity["id"], "name": self.identity["name"], "kind": self.identity["kind"]} if self.identity else None,
            "role": {"id": self.role["id"], "name": self.role["name"]} if self.role else None,
            "mode": self.mode,
            "rulesets": [{"id": r["id"], "name": r["name"], "source": r["source"], "rules": len(r["parsed"])} for r in self.rulesets],
            "max_repairs": self.max_repairs,
            "output_stream": self.output_stream(),
        }


class PolicyError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def _surface_ok(identity: dict, surface: str) -> bool:
    return "*" in identity["surfaces"] or surface in identity["surfaces"]


def resolve_identity(surface: str, identity_id: str = "", principal: dict | None = None, *,
                     require_bound: bool = False) -> dict | None:
    """Pick the AI identity for a request.

    A workspace identity that is bound to AI identities may only use those, on
    every surface. An
    explicit choice must be enabled. An identity with an empty surface list can
    be chosen anywhere; otherwise the surface must be listed or be "*". Without
    a choice the bound identity, then an exact surface match, then a "*"
    identity is used.
    """
    identities = [i for i in list_identities() if i["enabled"]]
    principal_id = principal["id"] if principal else None
    bound = [i for i in identities if principal_id and principal_id in i["principal_ids"]]
    if require_bound:
        candidates = [i for i in bound if _surface_ok(i, surface) or not i["surfaces"]]
        if identity_id:
            candidates = [i for i in candidates if i["id"] == identity_id]
        if not candidates:
            raise PolicyError(403, "Assign an enabled AI identity for this service account and surface")
        return next((i for i in candidates if surface in i["surfaces"]), candidates[0])
    if identity_id:
        identity = get_identity(identity_id)
        if not identity or not identity["enabled"]:
            raise PolicyError(404, "The selected AI identity does not exist or is disabled")
        if identity["principal_ids"] and principal_id not in identity["principal_ids"]:
            raise PolicyError(403, f"Your workspace identity may not act as '{identity['name']}'")
        if bound and identity not in bound:
            raise PolicyError(403, "Your workspace identity is bound to another AI identity")
        if identity["surfaces"] and not _surface_ok(identity, surface) and identity not in bound:
            raise PolicyError(403, f"'{identity['name']}' is not allowed on {surface}")
        return identity
    if bound:
        # A bound workspace identity never falls back to a less strict AI identity.
        return next((i for i in bound if surface in i["surfaces"]), None) or next(
            (i for i in bound if "*" in i["surfaces"]), bound[0])
    unbound = [i for i in identities if not i["principal_ids"]]
    return next((i for i in unbound if surface in i["surfaces"]), None) or next(
        (i for i in unbound if "*" in i["surfaces"]), None)


def build_policy(identity: dict | None, *, extra_rulesets: list[str] | None = None, draft_rules: list[_Rule] | None = None,
                 include_global: bool = True) -> Policy:
    role = get_role(identity["role_id"]) if identity else None
    seen: set[str] = set()
    rulesets: list[dict] = []

    def add(row: dict | None, source: str) -> None:
        if row and row["enabled"] and row["id"] not in seen:
            seen.add(row["id"])
            rulesets.append({**row, "source": source, "parsed": parse_rules(row["rules"])})

    if include_global:
        for row in list_rulesets():
            if row["is_global"]:
                add(row, "global")
    for ruleset_id in (role or {}).get("ruleset_ids", []):
        add(get_ruleset(ruleset_id), "role")
    for ruleset_id in (identity or {}).get("ruleset_ids", []):
        add(get_ruleset(ruleset_id), "identity")
    for ruleset_id in extra_rulesets or []:
        add(get_ruleset(ruleset_id), "selected")
    rulesets.sort(key=lambda r: (r["priority"], r["name"]))
    if draft_rules:
        rulesets.append({"id": "draft", "name": "Draft rules", "priority": 10_000, "source": "draft", "parsed": draft_rules})
    return Policy(
        identity=identity, role=role, mode=(role or {}).get("mode", "enforce"), rulesets=rulesets,
        instructions=(role or {}).get("instructions", ""), max_repairs=int((role or {}).get("max_repairs", 0)),
        restore_redactions=bool((role or {}).get("restore_redactions", True)),
    )


def check_model_allowed(policy: Policy, provider: str, model: str) -> None:
    allowed = (policy.identity or {}).get("allowed_models") or []
    if allowed and not any(entry in {f"{provider}:{model}", f"{provider}:*"} for entry in allowed):
        raise PolicyError(403, f"AI identity '{policy.identity['name']}' may not use {provider}:{model or 'default'}. "  # type: ignore[index]
                               "Select an allowed model in Settings.")


def check_rate(policy: Policy) -> None:
    identity = policy.identity
    if not identity or not identity.get("max_requests_per_hour"):
        return
    since = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    used = db.query_one(
        "SELECT COUNT(*) AS n FROM ai_guardrail_events WHERE identity_id = ? AND stage = 'input' AND time > ?",
        (identity["id"], since),
    )["n"]  # type: ignore[index]
    if used >= identity["max_requests_per_hour"]:
        raise PolicyError(429, f"AI identity '{identity['name']}' reached its limit of {identity['max_requests_per_hour']} requests per hour")


# --------------------------------------------------------------- evaluation


PLACEHOLDER = re.compile(r"\[\[REDACTED:[a-z0-9_:-]{1,60}:\d{1,5}\]\]")


class Vault:
    """Reversible placeholders for redacted input, so a model never sees the value."""

    def __init__(self) -> None:
        self.values: dict[str, str] = {}

    def token(self, label: str, value: str) -> str:
        for token, existing in self.values.items():
            if existing == value:
                return token
        token = f"[[REDACTED:{label}:{len(self.values) + 1}]]"
        self.values[token] = value
        return token

    def restore(self, text: str) -> str:
        for token, value in self.values.items():
            text = text.replace(token, value)
        return text


@dataclass
class Report:
    stage: str
    field: str
    decision: str = "allow"
    enforced: bool = True
    text: str = ""
    findings: list[dict] = field(default_factory=list)
    duration_ms: float = 0.0
    offset_map: list[tuple[int, int, int]] = field(default_factory=list)

    @property
    def blocked(self) -> bool:
        return self.enforced and self.decision == "block"

    def map_offset(self, offset: int) -> int:
        """Map an offset in the original text to the redacted text."""
        shift = 0
        for start, end, length in self.offset_map:
            if end <= offset:
                shift += length - (end - start)
            elif start < offset:
                return start + shift + length
        return offset + shift

    def public(self, include_text: bool = False) -> dict:
        out = {"stage": self.stage, "field": self.field, "decision": self.decision, "enforced": self.enforced,
               "blocked": self.blocked, "findings": self.findings, "duration_ms": round(self.duration_ms, 2)}
        if include_text:
            out["text"] = self.text
        return out


def evaluate(text: str, *, stage: str, language: str, policy: Policy, field_name: str = "text",
             vault: Vault | None = None) -> Report:
    """Run every applicable rule of the policy against one text."""
    started = time.perf_counter()
    text = text[:MAX_TEXT]
    report = Report(stage=stage, field=field_name, enforced=policy.enforced, text=text)
    spans: list[tuple[int, int, str]] = []
    decision = "allow"
    placeholders = [(m.start(), m.end()) for m in PLACEHOLDER.finditer(text)]
    for ruleset, rule in policy.rules():
        if not rule.applies(stage, language):
            continue
        for hit in rule.check(text):
            if hit.start is not None and any(hit.start < end and start < (hit.end or hit.start) for start, end in placeholders):
                continue  # A placeholder this pipeline inserted is not new sensitive data.
            effective = rule.action
            report.findings.append({
                "rule_id": rule.id, "rule_name": rule.name, "ruleset_id": ruleset["id"], "ruleset_name": ruleset["name"],
                "kind": rule.kind, "action": effective, "severity": rule.severity, "label": hit.label,  # type: ignore[attr-defined]
                "detail": hit.detail, "message": rule.message or hit.detail, "start": hit.start, "end": hit.end,
                "field": field_name,
            })
            if effective == "redact" and hit.start is not None and hit.end is not None:
                spans.append((hit.start, hit.end, hit.label))
            if _DECISION_ORDER[effective] > _DECISION_ORDER[decision]:
                decision = effective
    report.decision = decision
    if spans and policy.enforced:
        report.text, report.offset_map = _redact(text, spans, vault)
    report.duration_ms = (time.perf_counter() - started) * 1000
    return report


def _redact(text: str, spans: list[tuple[int, int, str]], vault: Vault | None) -> tuple[str, list[tuple[int, int, int]]]:
    merged: list[list[Any]] = []
    for start, end, label in sorted(spans):
        if merged and start < merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end, label])
    out, cursor, offsets = [], 0, []
    for start, end, label in merged:
        replacement = vault.token(label, text[start:end]) if vault else f"[REDACTED:{label}]"
        out.append(text[cursor:start])
        out.append(replacement)
        offsets.append((start, end, len(replacement)))
        cursor = end
    out.append(text[cursor:])
    return "".join(out), offsets


def combine(reports: list[Report]) -> str:
    return max((r.decision for r in reports), key=lambda d: _DECISION_ORDER[d], default="allow")


# -------------------------------------------------------------------- events


def record(*, actor: str, policy: Policy, surface: str, stage: str, reports: list[Report], provider: str = "",
           model: str = "", attempt: int = 0) -> None:
    findings = [f for r in reports for f in r.findings]
    if not reports:
        return
    db.execute(
        "INSERT INTO ai_guardrail_events (id, time, actor, identity_id, identity_name, role_name, surface, stage, decision,"
        " enforced, findings, provider, model, attempt, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (db.new_id(), db.now(), actor[:200], (policy.identity or {}).get("id"), (policy.identity or {}).get("name", ""),
         (policy.role or {}).get("name", ""), surface[:48], stage, combine(reports), int(policy.enforced),
         db.dumps(findings[:200]), provider, model, attempt, round(sum(r.duration_ms for r in reports), 2)),
    )


def list_events(*, decision: str = "", identity_id: str = "", stage: str = "", limit: int = 200) -> list[dict]:
    clauses, params = [], []
    for column, value in (("decision", decision), ("identity_id", identity_id), ("stage", stage)):
        if value:
            clauses.append(f"{column} = ?")
            params.append(value)
    where = f" WHERE {' AND '.join(clauses)}" if clauses else ""
    rows = db.query(f"SELECT * FROM ai_guardrail_events{where} ORDER BY time DESC LIMIT ?", (*params, limit))
    return [_row(r) for r in rows]  # type: ignore[misc]


def overview() -> dict:
    ensure_defaults()
    since = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    by_decision = {r["decision"]: r["n"] for r in db.query(
        "SELECT decision, COUNT(*) AS n FROM ai_guardrail_events WHERE time > ? GROUP BY decision", (since,))}
    top_rules: dict[str, dict] = {}
    for row in db.query("SELECT findings FROM ai_guardrail_events WHERE time > ? AND findings != '[]' LIMIT 2000", (since,)):
        for finding in db.loads(row["findings"], []):
            entry = top_rules.setdefault(finding["rule_name"], {"rule_name": finding["rule_name"], "kind": finding["kind"], "count": 0})
            entry["count"] += 1
    return {
        "rulesets": db.query_one("SELECT COUNT(*) AS n FROM ai_guardrail_rulesets")["n"],  # type: ignore[index]
        "roles": db.query_one("SELECT COUNT(*) AS n FROM ai_roles")["n"],  # type: ignore[index]
        "identities": db.query_one("SELECT COUNT(*) AS n FROM ai_identities")["n"],  # type: ignore[index]
        "last_24h": by_decision,
        "top_rules": sorted(top_rules.values(), key=lambda e: -e["count"])[:8],
    }


def catalog() -> dict:
    """Rule kinds with their defaults, for the rule editor."""
    kinds = []
    for kind, model in RULE_TYPES.items():
        schema = model.model_json_schema()
        kinds.append({
            "kind": kind, "description": (model.__doc__ or "").strip(), "redactable": model.redactable,
            "repairable": model.repairable, "schema": schema,
        })
    return {"kinds": kinds, "sensitive_categories": SENSITIVE_CATEGORIES, "sql_statements": list(SQL_STATEMENTS)}

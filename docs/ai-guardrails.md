# AI guardrails

AI guardrails check everything that goes to an AI model and everything that comes back. Open **AI guardrails** in the sidebar to manage them. When governance is on, only workspace administrators can open the page.

## Concepts

| Term | Meaning |
| --- | --- |
| Rule | One typed check. It runs on the input, the output or both. It blocks, redacts, warns or only logs. |
| Ruleset | A named list of rules. A global ruleset applies to every AI request. |
| AI role | A mode (enforce or monitor), rulesets, extra instructions for the model and a number of repair attempts. |
| AI identity | The identity an AI request runs as. It has one AI role, optional extra rulesets, allowed models and a rate limit. |
| Decision | What the guardrails did for one stage of one request. The **Decisions** tab lists them. |

Each AI edit uses the rulesets of its AI identity, of the identity's AI role and every enabled global ruleset.

## How a request runs

Every AI edit in the **SQL editor** and in **Notebooks** runs through a state graph with five steps:

1. **resolve_policy** picks the AI identity, builds its policy and checks the rate limit and the allowed models.
2. **guard_input** checks the instruction, the cell and the table names. A block ends the request before the model is called. Redacted values are replaced with placeholders such as `[[REDACTED:email:1]]`.
3. **generate** calls the selected model.
4. **guard_output** checks the answer. Built-in Spark SQL checks also run here.
5. **repair** sends a blocked answer back to the model with the violations. It runs at most as often as the role allows. Then the request fails.

When the role allows it, placeholders in the answer are replaced with the original values. The model never sees those values.

The browser shows output while it is generated only when no rule can change it. When only redaction rules apply, complete lines stream after redaction. When a block rule applies, the answer appears after all checks passed.

## Rule types

| Type | Checks | Can redact |
| --- | --- | --- |
| Pattern | Regular expressions that must not match, or must match | Yes |
| Keywords | Words and phrases | Yes |
| Sensitive data | Email, phone, card numbers (Luhn), IBAN (checksum), IPv4, credentials, access tokens, JWTs, private keys, passwords in connection strings, high-entropy strings | Yes |
| Prompt injection | A score from weighted signals, such as "ignore previous instructions", role markers and hidden characters | No |
| Length | Characters and lines | No |
| SQL policy | Statement types, allowed catalogs, table wildcards and the number of statements. Comments and string literals are ignored. | No |
| Python policy | Imports, calls and SQL inside `sql(...)` and `spark.sql(...)`, from the Python syntax tree | No |
| JSON schema | JSON that matches a schema | No |

A rule can be limited to languages. The instruction and table names count as `text`.

## Default setup

Boathouse creates these objects once, the first time the guardrails are used:

| Object | Content |
| --- | --- |
| **Baseline protection** (global) | Redacts credentials in input and output, warns on prompt injection, limits the request size |
| **Personal data** | Redacts email, phone, card numbers and IBANs |
| **Read-only SQL** | Blocks SQL that writes, changes schemas or changes grants |
| **Safe Python** | Blocks host access and destructive embedded SQL |
| **Strict injection defense** | Blocks likely prompt injection |
| **Workspace assistant** identity | Default on every surface, role with global rules only |
| **Read-only analyst** identity | Choose it in the AI editor to keep generated code read-only |
| **Automation agent** identity | Service identity with strict rules and 120 requests per hour |

## Choose the AI identity

1. A workspace user or service account bound to an AI identity always uses that identity.
2. Otherwise Boathouse uses the identity picked in the **Edit with AI** dialog.
3. Otherwise Boathouse uses the identity that is the default for the surface, then one for every surface.

An identity without default surfaces can only be picked in the dialog.

## Test rules

- Use **Playground** to run text against the policy of an identity or against chosen rulesets.
- Use **Test these rules** in the ruleset editor to run unsaved rules.
- Use **Overview** to see the effective policy of a surface and identity.

Tests send nothing to a model and write nothing to the decision log.

## Monitor before you enforce

Set an AI role to **Monitor** to try new rules. Requests then pass unchanged, and the **Decisions** tab shows what would have been blocked or redacted.

## What is stored

The decision log stores the rule, the category and character offsets. It never stores the matched text, the prompt or the answer. Clear it on the **Decisions** tab.

The graph runs inside the API process. Tracing to hosted services is switched off.

## Limits

- Detection is heuristic. Prompt injection scores and SQL statement detection can miss crafted input. Combine guardrails with grants in [Governance and security](governance-and-security.md).
- Regular expressions run in the API process. Patterns with nested quantifiers are rejected.
- When governance is on, only administrators can use AI editing. Bound service identities take effect for callers that the gateway lets through.

## Related documents

- [Integrations](integrations.md)
- [Governance and security](governance-and-security.md)
- [Architecture](architecture.md)

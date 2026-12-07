# AGENTS.md: docs

User and contributor documentation for Boathouse. The rules in the [root AGENTS.md](../AGENTS.md) also apply.

## Style

- Plain, simple English. One idea per sentence. Aim for 20 words or fewer.
- Active voice and present tense. Write instructions in the imperative: "Run the command", not "The command should be run".
- Use one term for one thing. The product is "Boathouse". The UI areas use their sidebar labels: **Catalog**, **SQL editor**, **Notebooks**, **Jobs & pipelines**, **Access**.
- Put UI labels in bold and code, paths, variables and commands in backticks.
- Give every command in a fenced block with a language tag.
- Link to the document that owns a topic instead of copying it. [configuration.md](configuration.md) owns environment variables.

## Files

| File | Owns |
| --- | --- |
| `README.md` | Index of all documents |
| `getting-started.md` | Install and first run |
| `user-guide.md` | Every UI area |
| `configuration.md` | Every `LAKEHOUSE_*` variable and its default |
| `architecture.md` | Components and request flow |
| `integrations.md` | Model providers, adapters, compute targets |
| `governance-and-security.md` | Users, grants, tokens, trust boundary |
| `ai-guardrails.md` | AI rulesets, AI roles, AI identities and the guarded edit pipeline |
| `feature-coverage.md`, `limitations.md`, `roadmap.md` | What works, what does not, what comes next |
| `troubleshooting.md`, `faq.md`, `development.md` | Problems, answers, contributor setup |
| `assets/` | Screenshots and brand files |

## Checks

```bash
grep -rn 'TODO\|FIXME' .                  # no placeholders
npx --yes markdown-link-check@3.13.7 -q README.md   # optional link check
```

When you change a variable, a default or a command in code, update the owning document in the same change.

## Boundaries

### ✅ Always

- Verify every claim against the code before you write it. State limits plainly.
- Keep `feature-coverage.md` honest. Planned work belongs in `roadmap.md`.
- Use relative links inside the repository.

### ⚠️ Ask first

- Replacing screenshots or brand assets.
- Renaming or moving a document. External links may point to it.

### 🚫 Never

- Never show real data, user names, host names, tokens or email addresses in examples or screenshots.
- Never use third-party logos, screenshots or brand assets. Name other products only to identify compatible software.
- Never describe a roadmap item as available.

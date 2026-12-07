# Governance and security

Boathouse has built-in governance: local users, roles, service accounts, grants and an audit log. Governance is off until you create the first administrator. While it is off, every visitor has full access.

## Turn on governance

Run this command on the API host, against the same database as the API:

```bash
cd backend
.venv/bin/python -m app.governance admin
```

- The command asks for a password with 12 to 256 characters.
- Governance is active as soon as the first administrator exists.
- If the API uses a non-default database, set `LAKEHOUSE_STATE_DB` to the same value first.
- `--credentials-file PATH` writes a generated password to a new private file instead of prompting.

Sign in, then open **Access**. Administrators add users, create roles, assign memberships, disable identities, reset passwords and manage grants. Users change their own password from the account menu. Boathouse always keeps at least one enabled administrator.

### Recover an administrator

```bash
.venv/bin/python -m app.governance admin --reset-password
```

The command sets a new password and revokes all sessions of that account.

## Grants

| Privilege | Allows |
| --- | --- |
| `BROWSE` | Catalog and table metadata. |
| `SELECT` | `BROWSE`, plus current table data and profiles. |
| `RUN` | Triggering an approved job through the automation API. |

- Grants on a catalog or schema apply to all tables below it.
- A direct table grant makes the parent catalog and schema visible for navigation.
- Grants bind to Unity Catalog object IDs. A new table that reuses a name does not inherit the old grants.

## Service accounts

Service accounts authenticate with revocable bearer tokens that expire. Open **Access → Service accounts** and choose **Issue API token**. Use a scope template for jobs, catalog access, compute monitoring, AI editing or another common workflow. Copy the secret when it appears.

The approved job API uses a `RUN` grant together with the token's job scopes and optional job list. Catalog reader scopes check the service account's catalog grants. See the [workspace API](api.md) for templates, endpoints and job examples.

## Audit log

The audit log records sign-ins, identity and grant changes, token events, authorized table reads, denied actions and automation requests. Passwords are stored as salted scrypt hashes. Tokens are stored as digests.

## Trust boundary

Boathouse grants control requests that go through the Boathouse API. They do not protect the services behind it.

- Spark Connect, Unity Catalog and object storage have their own network and authentication controls. Keep them on trusted interfaces, or secure them before you share access.
- The local Unity Catalog configuration has native authorization turned off.
- Arbitrary SQL, Python notebooks and workspace administration need a trusted administrator. A Python cell runs inside the API process.
- Boathouse supports local identities and table-level access. It has no row filters, column masks or per-user Spark isolation.

## AI guardrails

AI guardrails check the input and output of every AI edit. Credentials are redacted before they reach a model. See [AI guardrails](ai-guardrails.md).

## Secrets

- Provider credentials are encrypted with `LAKEHOUSE_INTEGRATION_KEY`, or with a private `.integration-key` file next to the database. Back up the key with the database.
- A provider connection can reference a server variable `LAKEHOUSE_CRED_*` instead of storing a value.
- Never commit `.env` files, database files or key files. The repository `.gitignore` excludes them.

## Report a vulnerability

See [SECURITY.md](../SECURITY.md). Do not open a public issue for a security problem.

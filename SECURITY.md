# Security policy

## Supported versions

Boathouse is in active development. Security fixes go into the `main` branch. Use the latest commit.

## Report a vulnerability

Do not open a public issue, discussion or pull request for a security problem.

Report it privately through GitHub:

1. Open the [Security tab](https://github.com/sayedmahmod/boathouse/security) of the repository.
2. Select **Report a vulnerability**.
3. Describe the problem, the affected version or commit, the steps to reproduce it and the impact.

You get a first answer within 7 days. We agree on a disclosure date with you after a fix is available, and we credit you in the advisory unless you prefer otherwise.

## Scope

In scope:

- The Boathouse frontend in `frontend/`
- The Boathouse API in `backend/`
- The Compute Kit in `compute-kit/` and the adapter protocol in `model-adapters/`

Out of scope:

- Unity Catalog, Apache Spark, Delta Lake, SeaweedFS, Kafka and the open-lakehouse data stack. Report those to their own projects.
- Problems that need an administrator account, because administrators can run arbitrary SQL and Python by design.
- Deployments that ignore the [trust boundary](docs/governance-and-security.md#trust-boundary), for example a data stack that is reachable from the internet without authentication.

## Hardening advice

- Create the first administrator before you share Boathouse with anyone.
- Keep Spark Connect, Unity Catalog and object storage on private interfaces.
- Put Boathouse behind HTTPS when other people use it.
- Back up `LAKEHOUSE_INTEGRATION_KEY` or the `.integration-key` file together with the database.

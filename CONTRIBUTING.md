# Contributing to Boathouse

Thank you for helping to improve Boathouse. This guide explains how to report problems, propose changes and open a pull request.

By taking part, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Ask a question or propose an idea

- Search the [issues](https://github.com/sayedmahmod/boathouse/issues) and [discussions](https://github.com/sayedmahmod/boathouse/discussions) first.
- Use **Discussions** for questions and early ideas.
- Use an **issue** for a reproducible bug or a concrete feature request. The templates ask for the information we need.
- Report security problems privately. See [SECURITY.md](SECURITY.md).

## Set up

Follow the [development guide](docs/development.md). In short:

```bash
git clone https://github.com/sayedmahmod/boathouse.git
cd boathouse
./start.sh
```

Each directory has an `AGENTS.md` file with the exact commands and rules for that part. They apply to people and to AI coding agents alike.

## Make a change

1. Open or pick an issue, and say that you work on it.
2. Create a branch from `main`, for example `fix/alert-threshold` or `feat/table-comments`.
3. Keep the change focused on one topic.
4. Add or update tests for backend behaviour.
5. Update the documentation in `docs/` when user-visible behaviour changes.
6. Run the checks.

## Checks

```bash
cd frontend
npm run lint
npx tsc --noEmit
npm run build

cd ../backend
.venv/bin/python -m unittest discover -s tests -v
uvx ruff@0.14.0 check .
```

Continuous integration runs the same checks and a secret scan on every pull request.

## Pull requests

- Write a clear title in the imperative mood, for example "Add CSV export to the result grid".
- Fill in the pull request template. Link the issue.
- Add screenshots for UI changes, in the light and the dark theme. Use sample data only.
- Expect review comments. Push new commits to the same branch.

## Rules for every contribution

- Do not commit secrets, `.env` files, database files or key files.
- Do not add third-party logos, screenshots, fonts or other brand assets. Mention other products only to identify compatible software.
- Keep the compatibility identifiers listed in [AGENTS.md](AGENTS.md#-never).
- Write code comments and documentation in plain English.

## License

By contributing, you agree that your contribution is licensed under the [MIT License](LICENSE).

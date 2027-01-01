# Contributing to OpenPromo

Bug reports, ideas and pull requests are welcome.

## Reporting a bug

[Open an issue](https://github.com/duckduckdeploy/openpromo/issues/new/choose) with what you did, what
you expected and what happened. Remove API keys and private addresses from logs first. Security
problems go through [SECURITY.md](SECURITY.md), not a public issue.

## Changing code

For anything large, open an issue first so we can agree on the approach.

You need Node 26, pnpm 10 and Docker (for Postgres).

```bash
pnpm install
cp .env.example .env      # set AUTH_SECRET and ENCRYPTION_KEY
docker compose up -d postgres
pnpm db:migrate
pnpm dev
```

The README's [Development](README.md#️-development) section describes the folders, and how to work
without a HybridAPI key.

Before opening a pull request:

```bash
pnpm typecheck
pnpm test
```

- Keep each pull request to one change, and say why it is needed.
- Add or update a test when behaviour changes.
- After editing a database schema, run `pnpm db:generate` and commit the migration. Do not edit
  migrations that are already on `main`.
- Update `.env.example` and the docs when you add a setting.
- Never commit real keys, customer data or `.env` files. Use obvious placeholders in tests.
- Check the licence of any new dependency, font, picture or sound, and list it in
  [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) if it is not under a permissive licence.

Both checks, `test` and `docker`, must pass before a pull request is merged.

## Licence

Contributions are made under the project's [MIT licence](LICENSE). By taking part you agree to the
[code of conduct](CODE_OF_CONDUCT.md).

# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem. Report it privately instead:
**[Report a vulnerability](https://github.com/duckduckdeploy/openpromo/security/advisories/new)**
(on GitHub: Security → Advisories → Report a vulnerability). Only the maintainers can see it.

It helps to include:

- what an attacker could do, and what they need first (an account, a shared link, nothing)
- the steps to reproduce it, or a small proof of concept
- the commit you tested, and whether it was self-hosted or openpromo.gg

We will reply in the report, work on a fix there and credit you when it is published, unless you
would rather not be named.

## Testing

Test on your own copy: `docker compose up -d --build` runs everything on one computer. On
openpromo.gg, use only accounts you own, do not read or change other people's data, and do not run
load or denial-of-service tests.

## Supported versions

OpenPromo is early and has no long-term release branches. Fixes go to `main`, so self-hosted copies
should follow it.

## For self-hosters

Keep `.env` private, and back up `ENCRYPTION_KEY`: it protects the stored HybridAPI keys. If a server
may have been broken into, replace every key it held, including HybridAPI, storage and email keys.

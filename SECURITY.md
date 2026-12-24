# Security

## Report a problem

Please do not open a public issue for a security problem. Use GitHub's private vulnerability reporting
on the repository's Security tab, or contact the maintainer through GitHub.

## How this project handles data and secrets

- Only public open data is loaded. Address, city, precinct, and narrative fields are not stored.
- Secrets live in `.env`, `apps/worker/.dev.vars`, GitHub Actions secrets, and Wrangler/Hyperdrive. They are
  never committed.
- The public dashboard is read-only. The Worker exposes only `GET` routes with bounded query values.
- Production CORS allows only the Pages origin.

## Hardening checklist

- [x] Use a read-only Neon role (`janitor_ro`) for the Worker's Hyperdrive connection. The owner role is used
  only for migrations and loads.
- [x] CI runs database integration tests, Worker route tests, and a local load test on every PR.
- [x] A scheduled health check opens a GitHub issue when the API is down, stale, or has failed runs.
- [x] Keep the dashboard and API dependencies current through Dependabot.
- [ ] Rotate the Neon password and Hyperdrive connection string if a credential is ever exposed.
- [ ] Add a custom domain so `ALLOWED_ORIGIN` can be a stable origin you control (the account has no zone yet).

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

- Use a read-only Neon role for the Worker's Hyperdrive connection (owner role is used only for migrations
  and loads).
- Keep the dashboard and API dependencies current through Dependabot.
- Rotate the Neon password and Hyperdrive connection string if a credential is ever exposed.

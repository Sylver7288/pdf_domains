# Integration notes

- Existing app: React + Express + SQLite SaaS. Preserve its current authenticated user and domain-expiry monitoring.
- Add domain failover as a separate, user-scoped feature under Domains; do not reuse the expiry table for targets or health state.
- Rotator reference files are in rotator-reference/. Port the health-check/rotation concepts into Express; do not copy the PHP deployment or the global unauthenticated health-check endpoint.
- Use per-account ownership checks, plan limits, scheduled checks, transition-only notifications, and an allowlisted public resolver.
- Keep secrets in Replit Secrets/environment configuration. Do not add the original .env, database, Git history, or node_modules.

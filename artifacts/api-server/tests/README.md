# Failover API regression tests

Run from the workspace root:

```sh
pnpm --filter @workspace/api-server test
```

The suite uses Node's built-in test runner and the existing `tsx` loader.
No new test dependencies, running workflow, live domain, or credentials are
needed. Each test file starts the real Express app on an ephemeral loopback
port, using the production routes, auth middleware, schemas, services, and
SQLite migrations.

The helper configures a fresh temporary data directory and random test-only
signing key **before** importing the app. It closes the server/database and
removes the directory afterward. Never point these tests at an existing database.
Only DNS lookup and outbound native HTTP/HTTPS requests are mocked; health
classification, destination validation, address pinning, persistence, selection,
and ownership checks run unchanged. Every DNS lookup and outbound request must
have an explicit fixture, so adding a test cannot accidentally contact a live
domain. SMTP is replaced with the app's in-memory test transport.

Files run in isolated processes, one at a time. Tests inside each file are
sequential because their outbound fixtures and database are shared. Group
creation's initial background health check is drained before resetting data.
Rate limiting is skipped through the app's existing test-mode behavior; rate
limit enforcement itself is not covered by this suite.

Coverage includes authenticated management and ownership, Free-plan limits,
target CRUD and invalidation, unsafe URL forms, private/reserved and mixed DNS
answers, transport errors/timeouts, HEAD-to-GET fallback, public priority and
round-robin resolution, stale/disabled/unhealthy groups, persisted private
history, and plan-aware scheduled checking.

Deferred HTTP fixtures pause at the actual outbound request until explicitly
released. Regression cases cover destination edits (including edits away and
back), disabling/re-enabling, and deletion during a check, plus a newer check
finishing before an old result. Discarded results cannot approve a changed
destination, overwrite its health, or enter its history.

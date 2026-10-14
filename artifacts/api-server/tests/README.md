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
The existing failover helper skips rate limiting through the app's test-mode
behavior. `rotations-rate-limits.test.js` instead imports its own independent
helper with `TEST_RATE_LIMITS=1` before loading application modules. The default
test command runs it in a separate process, so its limiter stores, environment,
temporary database, and transport mocks cannot leak into the bypassed suite.
Do not use the test runner's `--test-isolation=none` option.

Run just the enforcement tests from the workspace root:

```sh
pnpm --filter @workspace/api-server exec node --import tsx --test tests/rotations-rate-limits.test.js
```

These tests exercise the real manual-check and public-resolution endpoints.
They cover the exact 30/user/minute and 300/IP/minute boundaries, shared manual
quotas across groups and login tokens, independent users on the same IP,
`RATE_LIMITED` errors and retry headers, and no outbound work or history writes
on rejected checks. Requests run immediately against local fixtures; there is
no minute-long wait, production network traffic, or change to the existing
limiter bypass.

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

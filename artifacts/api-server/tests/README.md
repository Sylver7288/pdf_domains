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

`rotations-rate-limit-expiry.test.js` uses the same independent helper in its
own process. It freezes only `Date` with Node's mock clock, leaving HTTP and
timeout timers real. Exhausted quotas remain blocked halfway through the
window and one millisecond before expiry, with exact remaining/reset and
retry headers. At/after expiry, a full new quota is available: manual checks
perform outbound fixture work and persist fresh health/history, while public
resolution resumes round-robin selection without checking targets. No limiter
store is reset, window is shortened, or real minute-long sleep is needed.

Run just the expiry tests:

```sh
pnpm --filter @workspace/api-server exec node --import tsx --test tests/rotations-rate-limit-expiry.test.js
```

`rotations-rejected-rate-limits.test.js` uses the limiter-enabled helper and a
Date-only mock clock to send anonymous, malformed-session, revoked-session,
outdated-session, and cross-account checks against an owner's real group.
Rejections perform no DNS/outbound work or health/history writes. The owner
retains all 30 manual checks, with a window starting at their first legitimate
check and renewing at its exact deadline. Cross-account attempts consume only
the requester's quota, preserving current behavior. This suite covers rejected
management requests, not public-link traffic.

Run just the rejected-management tests:

```sh
pnpm --filter @workspace/api-server exec node --import tsx --test tests/rotations-rejected-rate-limits.test.js
```

`rotations-mixed-rate-limits.test.js` verifies both flows on the same loopback IP
using the independent rate-limit helper and a Date-only mock clock. Exhausting
public resolution leaves all 30 authenticated manual checks available, with
fixture work and persisted history. Staggered windows prove public resolution
renews its own full quota while manual checks remain blocked, and renewing
manual checks cannot reopen an exhausted public quota. It runs in its own
process and explicitly stays below the global 1000/IP/15-minute quota.

Run just the mixed-flow test:

```sh
pnpm --filter @workspace/api-server exec node --import tsx --test tests/rotations-mixed-rate-limits.test.js
```

`rotations-global-rate-limits.test.js` deliberately reaches the overall
1000/IP/15-minute quota in its own isolated process with the limiter-enabled
helper. Four Date-controlled minute windows each allow 250 public resolutions,
below the shared 300/IP/minute limit, across two round-robin slugs. Global
rejections show exact 1000/900-second policy, remaining/reset and retry headers,
and cannot change selection, health, history, or outbound counters, even after
the public quota renews. A real scheduled fixture check keeps health fresh for
the 15-minute boundary without spending API slots. Rejection one millisecond
before expiry and recovery exactly at expiry prove denied requests do not
extend the global window; the recovered API and full public quota both work.
Production limits and the helper bypass remain unchanged.

Run just the overall-traffic regression:

```sh
pnpm --filter @workspace/api-server exec node --import tsx --test tests/rotations-global-rate-limits.test.js
```

`rotations-scheduled-rate-limits.test.js` uses the limiter-enabled helper and a
Date-only mock clock to interleave real scheduled monitor runs with authenticated
manual checks. Scheduled fixture work persists fresh health/history before the
first manual request, midway through its quota, and while it is exhausted.
Exact remaining/reset headers prove scheduled work neither spends the 30/user/minute
quota nor starts, resets, or extends its window. Rejected manual requests do no
work; the full quota renews at its original deadline. Only fixture due timestamps
are changed to fit the five-minute Pro cadence into this scenario; production
behavior is unchanged. All 64 API requests stay below the global limit.

Run just the scheduled/manual regression:

```sh
pnpm --filter @workspace/api-server exec node --import tsx --test tests/rotations-scheduled-rate-limits.test.js
```

`rotations-proxy-rate-limits.test.js` uses a separate temporary database and real
local HTTP proxy sockets, with clients bound to different loopback addresses.
It leaves `TRUST_PROXY` unset to verify the current default of one trusted hop,
including independent 300/IP/minute quotas and spoofed forwarded entries to the
left of the socket address appended by ingress. A second, test-only topology
trusts `127.0.0.1/32` and verifies that an untrusted peer's forwarded headers
cannot reset its quota. Rejections across slugs leave selection/history unchanged.
Only loopback HTTP traffic is allowed; DNS and external HTTP/HTTPS work fail.

Run these proxy cases alone:

```sh
pnpm --filter @workspace/api-server exec node --import tsx --test tests/rotations-proxy-rate-limits.test.js
```

These fixtures do not establish the live deployment topology or change its
settings. Numeric one-hop trust requires the API to be reachable only through
ingress that appends or overwrites the actual client address; it does not itself
reject a direct peer's forwarded headers. Address-restricted trust is tested as
a separate supported configuration, not asserted to be the production setting.

`login-rate-limits.test.js` reuses the local socket/proxy helper with real
limiters in an isolated process and temporary users. It tests both the exported
`loginLimiter` in a minimal harness and the real `/api/auth/login` route.
Ten failed attempts exhaust only that socket's 15-minute quota; another socket
can sign into the same account and still use all ten failed attempts. Spoofed
forwarded entries cannot restore the exhausted quota. Twelve successful sign-ins
with one failure slot left prove `skipSuccessfulRequests` preserves that slot,
while the next failure exhausts it. Real successes return the user and auth
cookie; blocked correct credentials cannot sign in. No public-resolution
requests, shortened windows, external network, or production trust edits are used.

Run just the sign-in cases:

```sh
pnpm --filter @workspace/api-server exec node --import tsx --test tests/login-rate-limits.test.js
```

Coverage includes authenticated management and ownership, Pro-only access and plan limits,
target CRUD and invalidation, unsafe URL forms, private/reserved and mixed DNS
answers, transport errors/timeouts, HEAD-to-GET fallback, public priority and
round-robin resolution, stale/disabled/unhealthy groups, persisted private
history, and plan-aware scheduled checking.

Deferred HTTP fixtures pause at the actual outbound request until explicitly
released. Regression cases cover destination edits (including edits away and
back), disabling/re-enabling, and deletion during a check, plus a newer check
finishing before an old result. Discarded results cannot approve a changed
destination, overwrite its health, or enter its history.

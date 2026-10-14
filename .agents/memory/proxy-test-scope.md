---
name: Proxy test scope
description: Limits of local proxy tests and the prerequisite for changing deployed proxy trust.
---

Keep proxy topology assumptions explicit. A local fixture with one ingress that
appends the actual socket client proves limiter behavior for that topology,
not the live deployment's reachability or header handling.

**Why:** the assigned proxy-verification scope required controlled local fixtures
and prohibited changing production trust settings without establishing the
intended proxy topology. Numeric hop trust does not authenticate the proxy:
direct API access can turn an attacker-supplied forwarded address into client
identity.

**How to apply:** before any production trust change, establish ingress paths,
hop counts, forwarded-header handling, and whether the backend can be reached
directly. Treat address-restricted fixture configurations as test scenarios,
not evidence that production uses or should use that configuration.

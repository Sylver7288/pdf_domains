---
name: Entry-domain ingress and ownership
description: Preview ownership is not live hosting; original Host routing requires a separately approved ingress setup.
---

Treat DNS TXT verification as point-in-time ownership proof, not evidence that
live hosting, TLS, or visitor DNS routing is connected.

**Why:** the user chose SQLite preview with no publication or DNS activation.
Custom-domain ingress topology has not been established or approved.

**How to apply:** preserve an explicit hosting-not-connected state in preview.
Later live setup must establish original-Host preservation and actual HTTPS
ingress behavior before activating traffic. Do not compensate for rewritten
Host headers by trusting arbitrary forwarded-host headers or changing proxy
trust based on local fixtures.

Do not let unavailable groups or ineligible owners silently relinquish verified
domain claims to another account. Release claims only through explicit
configuration removal/reset or deletion, and require independent current
ownership proof for reassignment.

**Why:** an account downgrade, suspension or health outage is not evidence that
someone else owns the domain. Automatically allowing takeover during an outage
would weaken account isolation.

**How to apply:** distinguish routing eligibility from claim ownership, and
design any future periodic revalidation or domain-transfer policy explicitly.

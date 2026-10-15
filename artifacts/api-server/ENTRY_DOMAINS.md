# Entry domains in the SQLite preview

Saving an entry domain is a draft, not proof of ownership. The feature is Pro-only
(administrators retain access) and uses the existing accounts and SQLite database.
The default entry hostname is blank. Generated `/r/:slug` links are unchanged.

## Ownership verification

1. Save a public hostname in the group's Settings.
2. Choose **Generate TXT record** in its entry-domain card. The server issues a
   random, account/group/domain-bound challenge valid for 24 hours.
3. If you choose to verify ownership, manually add that exact TXT record at your
   DNS provider. This is optional; the app never changes DNS itself. Providers may
   expect a zone-relative name instead of the full hostname shown.
4. Choose **Check ownership**. TXT chunks are joined within each record and must
   exactly match the current challenge. DNS failures do not create a claim.
5. **Ownership verified · hosting not connected** means proof succeeded, not that
   HTTPS, live DNS ingress, or hosting has been connected.

Drafts do not reserve hostnames. Only one verified group can claim a normalized
hostname across all accounts, enforced by a partial unique SQLite index.
Disabled groups and downgraded/suspended accounts keep their claims but cannot
route; this prevents another account from taking a temporarily unavailable host.

Changing/clearing the hostname, generating a new challenge, deleting the group,
or deleting its owner removes the claim immediately. Metadata edits and
normalized no-op hostname edits do not reset ownership. A different group needs
its own current TXT proof; an old group's TXT record cannot be reused.
Verification rechecks the challenge and account eligibility after DNS completes,
so in-flight proofs cannot restore claims after edits, reissue or deletion.

## Preview routing

**Preview routing** calls the authenticated account-scoped preview endpoint. It
selects the same destination as an actual entry-domain request but returns JSON
without navigating, publishing, or claiming that hosting works. Round-robin
previews advance the shared selection cursor.

The public `GET /api/entry` endpoint accepts only a strict original `Host` header
(normalized public hostname, optionally port 80 or 443). It resolves only verified
claims and returns an uncached `302 Location` to an enabled healthy destination.
It does not use `X-Forwarded-Host`, Express's proxy-derived `req.hostname`, or a
query/body domain as ownership proof or routing authority. Unknown/unverified
hosts fail closed. Owner entitlement/status, enabled group, recent group checks,
healthy enabled destinations and priority/round-robin selection are shared with
the generated `/r` resolver.

## Later live hosting — separate approval required

No deployment, DNS traffic change, TLS setup, storage migration, or authentication
replacement is part of this preview. **Do not point DNS at the preview URL.**

For a separately approved live rollout:

- Choose a durable hosting/storage arrangement compatible with existing SQLite
  data; do not silently migrate storage.
- Configure the exact entry hostname and its HTTPS certificate.
- Configure ingress to route entry-domain visits to `/api/entry`, preserving the
  original `Host` header rather than substituting the internal upstream host.
  Decide which paths are entry traffic; the current resolver does not copy
  incoming paths or queries onto destinations.
- Establish the real proxy topology and direct-backend reachability before
  changing proxy trust or interpreting forwarded headers.
- Verify real custom-host HTTPS requests, unknown-host rejection, no caching,
  disabled/stale/unhealthy groups, domain removal and reassignment before sending
  visitors to it.

Verification is a point-in-time ownership check; this preview does not periodically
revalidate TXT records or detect later registrar ownership changes. Keeping
ownership current throughout a domain's lifecycle needs a separately scoped
revalidation policy before a live rollout.

## Checks

`pnpm --filter @workspace/api-server test` includes isolated temporary SQLite
tests for ownership, competing cross-account proofs, challenge expiry/reissue,
edits and deletion during DNS verification, entitlement changes, Host spoofing,
shared fail-closed selection and additive/idempotent upgrades of old draft data.
Tests use TXT and destination network fixtures, never live DNS or workspace data.

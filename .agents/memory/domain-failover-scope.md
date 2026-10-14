---
name: Domain failover scope
description: User-approved constraints for integrating domain failover into PDF Genius AI.
---

Domain failover is an additional feature in the existing PDF Genius AI product, not a replacement for its domain-expiry monitor. Preserve the current account authentication and SQLite storage unless the user explicitly approves a storage migration.

**Why:** the user asked to integrate domain rotation as a feature while keeping the existing SaaS project, and did not authorize replacing its storage.

**How to apply:** keep expiry monitoring separate from failover management; do not migrate the database as part of routine feature work.

The editable project was prepared as a clean copy without the original SQLite database or `.env`; the user approved removing the raw ZIP uploads. Existing accounts and data from those archives are intentionally not present.

**Why:** the user selected a sanitized project copy and approved removing both raw uploads.

**How to apply:** treat the current project as a fresh environment; do not attempt to restore account data or secrets from the removed archives.

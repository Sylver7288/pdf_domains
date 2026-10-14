---
name: Failover check identity
description: Why destination health checks need revision identity across concurrent edits.
---

Use destination-specific revisions to invalidate pending health checks, rather than relying only on URL equality or general edit timestamps.

**Why:** URL equality misses edits away and back and disable/re-enable cycles. Millisecond timestamps can collide, while general edit revisions would unnecessarily discard checks after label or priority edits. A discarded old result must also leave a newer destination's successfully checked health intact.

**How to apply:** when extending target mutation or check persistence, distinguish destination/enablement changes from metadata edits. Match the checked destination revision before changing health, history, or transition alerts; never reset current health merely because an old result was discarded.

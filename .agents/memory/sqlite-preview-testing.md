---
name: SQLite preview testing
description: The testing helper's default database connection is not this app's SQLite store.
---

Do not use a testing helper's default built-in database connection to seed this application's preview fixtures.

**Why:** it reached an empty PostgreSQL database rather than the existing SQLite application database, so it could not create the intended fixture. That limitation was not a failure of the app.

**How to apply:** explicitly use the application's SQLite connection for narrowly scoped, temporary demo fixtures, or use isolated SQLite integration tests. Never migrate storage or seed unrelated databases to work around this mismatch.

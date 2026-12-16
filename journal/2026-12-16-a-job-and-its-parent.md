# One job appeared twice

16 December 2026

Take a plain record containing two linear jobs. Move the first one into a local. Now save both the original record and the local. The old checker could accept this through an initializer, a pure helper and an alias. SQLite ended up with two copies of the same job. The checker used different paths for a saved field and a nested function argument.

The [ownership pass](../compiler/src/checker.rs) now records each owned part of an ordinary record by its full path. Moving a group has to consume every part. Moving one part leaves the others available, and the [controls](../compiler/src/ownership_tests.rs) test reconstructing a valid pair from those parts. A layout above 32 levels or 2,048 tracked components per binding is rejected.

An explicitly linear record or enum is itself the handle. Taking a second owned handle out of it would discard the wrapper. Matching its tag could lose it even with a plain payload. Use read-only inspection, or an ordinary group containing separately owned handles. The parser also rejects modifiers it had silently discarded on aliases. An unqualified alias still inherits its base type's ownership.

These are structural guarantees. Two independently constructed jobs with equal identifiers are still a question about identity.

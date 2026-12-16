# Reaching the suspect record

16 December 2026

The [earlier check](2026-12-16-the-hidden-record.md) found a valid record on which a migration changed the filing ID. That alone said little about existing customers. In one solver example the initial counter was zero and the stored counter was 12,345. The code copies one into the other.

We kept the violating condition and [joined it](../compiler/bin/model/migration-targets.mjs) to the earlier program's actual updates. That found a start with the right counter. Another program needed a caller to submit 12,318 because it adds 27. A third case needed a timer to fire at the right clock reading. A fourth required a pending read. Adding a reply guard to the old release prevented that last history.

The [reproduction](../compiler/bin/model/migration-history.mjs) uses only ordinary inputs and an empty database. Both copies can initially say pending. After settling and finishing a filing one says north and the other south. A separate edit divides by zero at startup. Both differences repeated with fresh executables.

One [control](../scripts/refine-migration.test.mjs) can never store that number. Another changes an ID that the program never shows. Neither supplied an observable difference. A general proof must still handle every record admitted by its premises.

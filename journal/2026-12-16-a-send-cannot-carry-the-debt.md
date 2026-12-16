# A queued send can still disappear

16 December 2026

We put a linear job into a notification and finished the machine. The callback threw. We then put a job into a durable send and let a caller change states before delivery. The SQLite outbox had no pending work and the recipient had seen no request. Both programs had satisfied ownership checking.

There were two other ways to lose a job. A handler receiving a plain value under the same name as a saved handle could hide the original binding. A deferred event could carry a handle past a state change into terminal history, where it could never run. The earlier fix to preserve completed history made that last case particularly clear.

The [new controls](../compiler/src/ownership_tests.rs) cover incoming names, attempt bindings, grouped handlers and the three channels. Keep the job in state and pass its plain identifier to a command. A grouped handler must use the same binding and type for each alternative. The tests also keep a successful case for reading an ID without consuming the job.

This is conservative. A trusted service could take responsibility on a real handoff, and an application could guarantee replay before completion. The language currently has no such transfer guarantee. Accepting these programs on the mere possibility of eventual delivery would be unsound.

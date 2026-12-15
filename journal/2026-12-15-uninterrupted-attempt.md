# Which request was owed an answer?

The earlier retry work made a reply visible even if it reissued exactly
the same operation. Cancellation has the converse problem. A caller can
reenter Waiting and replace a request without receiving any reply. The
operation name is continuously present. The attempt is not.

The [SQLite control](../04-bench/attempts.test.mjs) restarts a read after
300 ms, just before each old answer returns. Every response is successful
and within its one-second transport timeout. After 100 responses the store
contains 100 cancelled attempts, one pending attempt and no settlements.
Allowing the next answer through settles it. TLC used to certify eventual
completion even if the caller continued replacing requests forever.

The [exporter](../compiler/src/codegen_tla/attempts.rs) now separates
generations of the default delivery condition if another event can interrupt
the attempt. A separate promise of eventual success for the handler is
stronger and remains visible. The infinite replacement cycle now fails
progress. A single permitted restart and an uninterrupted sibling still
pass. Weakening the distinction by changing the fairness clause or suppressing
the generation update makes TLC pass again. The independent progress and
edge checks catch the respective changes on both TLC releases.

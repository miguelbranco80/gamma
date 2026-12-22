# Can a rejected argument keep a worker awake forever?

17 December 2026

A press has one pending scan and an alarm due after three seconds. The alarm queues two more readings. A type on the second argument rules out every reading at or after 7,531 ms. When a worker first pumps at that boundary, it cannot even construct the list of commands.

The [clock check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#will-waiting-longer-unblock-the-alarm) previously needed a rejection during command validation. Here there is no such call. The generated code allocates both attempt numbers and fails while evaluating the second reading. On the actual SQLite path we check that the timer was marked fired inside the open transaction, that the same exception came back, and that rollback restored the preceding image. A reopened worker still has an immediately runnable alarm and an unclaimed scan.

Fix that checkpoint and free only the dispatch time. Z3 cannot find any later safe clock admitting all the active request arguments and guards. Changing the type to allow zero or exactly 7,531 ms gives a useful contrast. When this version first fails at 3,000 ms it has a single later solution. The next worker actually committed there.

The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/blocked-alarm.test.mjs) check changes of failure stage, a fixed string and a different helper that blocks a proposed retry. Six changes to the host invalidate the evidence. All 120 related tests passed. A claim already held by another worker or new external input can still change the situation.

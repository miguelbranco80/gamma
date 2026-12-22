# Can both answers arrive and leave nothing to do?

17 December 2026

Checklist was a useful exception to the old rule. At entry it issues two
requests with the same name. One answer can leave the machine in place,
so treating the operation as a single yes or no lost the other request.
The [new check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/work-batches.mjs) keeps a slot for
each request and tries every order of replies. If the handlers could use
the last slot and still stay, it withholds the result. Starting a new
entry starts the same argument again.

On fresh inputs the [audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/work-audit.mjs) reran 55
solver files. The original pass left two of 53 programs unresolved.
Checklist and the timing example now join the 30 that always have a
request or alarm while unfinished. The other 21 can depend on a caller.
No author supplied a new invariant.

The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/work-exclusion.test.mjs) try both first
answers on SQLite, repeat the same answer, reopen the store and reclaim
the other request. They also remove a lane, change an alarm and exercise
a handler that refuses every delivery. The parcel example can still get
stuck. That matters for the wording in [review](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-two-replies-leave-an-empty-queue).
We proved that something remains scheduled or a caller has a handler,
under the stated storage and version assumptions. To make progress, the
event has to arrive and the decision has to commit.

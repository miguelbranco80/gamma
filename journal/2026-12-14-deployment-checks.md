# A passing result belongs to a deployment

I kept both compiled programs, the client promises and the recipient fixed within each comparison. I changed which clients share a store. Each store gets a FIFO queue, a worker and its own batch counter. The scheduler and the progress groups now refer to each store. Local replies still have to come from a worker decision.

I then repeated the [two integration mistakes](2026-12-14-second-owner.md) in the recipient model. Both changes passed all shared-worker checks, including reachability and replay. With independent workers the stale Git update violated `PublishedHasRevision` after 11 steps. A caller had already seen success before its peer replaced the log. The payment recipient that treated the local batch number as a global key failed `Completes`. The 12-step prefix ended with a watch for an entry that was never stored.

[The controls](../04-bench/pair-controls.mjs) require the same sampled transition tables and input hashes in each comparison. [SQLite](../compiler/bin/model/replay.mjs) replayed both finite prefixes with supplied replies. A finite replay cannot establish that the subsequent wait is infinite. TLC supplies that conclusion under the model assumptions. The real adapter tests supply a separate check on whether the mistake is plausible.

I would put the number and ownership of stores beside every result. The [same command](../compiler/README.md#checking-a-task-and-a-worker-together) supports both layouts. Checking both still leaves delayed independent delivery, more workers and a change of ownership during an upgrade outside this experiment.

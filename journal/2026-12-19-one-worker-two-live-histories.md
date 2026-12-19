# One worker, two live histories

19 December 2026

When TLC left the second caller waiting, my first thought was to replay just the worker with one ticket. That misses an important part of the trace. Another caller had started and cancelled. There is also a difference between two queued calls and two assigned calls.

The [joint replay](../compiler/bin/core/joint-cycles.mjs) now takes each party's decision sequence from the same counterexample. It asks for concrete arguments, starts the callers in the observed order and lets the actual SQLite queue choose the batch. Service results are synthetic. The executable still chooses the branch. A matching replay needs the caller and worker histories, the interleaving of their committed decisions and the order and assignment of outstanding tickets.

Locally I repeated the timeout loop three times for payments and for Git. Each database reopened with one caller waiting. Payments had been watching for a receipt. Git never obtained a revision.

I then fixed two [particular traces](../04-bench/automatic/core-linked.test.mjs) to avoid depending on which loop TLC picks. In one the second payment arrived while the first batch was in progress. Both tickets remained pending and only the first was assigned. In the other both were assigned and the first got a receipt. Only the second remained pending. Switching the caller that performed an earlier decision broke the comparison even with the same two individual histories.

The replay checks the visible decision sequence. Claim placement, infinite repetition and the truth of a service reply are separate questions.

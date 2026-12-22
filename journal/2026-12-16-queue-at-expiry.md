# An order with no time left

16 December 2026

Two versions helped us find an edit that extended a deadline. Can a single file give a reader equally concrete information? The source already identifies the dispatch cutoff. The [new check](../compiler/bin/model/issue-cutoff.mjs) also picks up incoming state fields of type Instant. It asks whether the decision takes place before, at or after each of these dates and how the cutoff relates to the stored dates. This requires no names like “deadline” and no user theorem.

In the [pickup and publishing examples](../04-bench/auto-holdout/field/README.md), each program originally queued the write strictly before its cutoff and copied the stored instant. In each service one edit moved the cutoff and another allowed a request at expiry. A concrete SQLite run supplies the example. A solver exclusion covers all successful issues in the check's scope, including the second of two sends of the same operation in a decision.

The [original scheduler](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/issue-cutoffs.test.mjs) also queues work at expiry when given a zero window. A worker can answer Expired without calling an adapter. That might be exactly what an owner wants. The evidence makes this case visible without assigning an intent to a zero.

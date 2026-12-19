# Answer and ask again

19 December 2026

I changed the [payment task](../04-bench/exp4-payments/payout.gamma) to submit another local call in the continuation of the first one. Two callers submitted work and the worker finished the batch. On reopening the database both callers had answers. Both were also still waiting.

That is a problem with asking whether every caller eventually stops waiting as a proxy for service. A transaction can retire one ticket and admit the next before exposing any state. Even an empty queue may never be observable.

In the [combined schedule](../compiler/bin/core/linked.mjs) the queue holds caller addresses. At most one unresolved ticket can occupy an address. During publication the old head leaves, the caller takes a matching local return, and any new request goes at the back. A separate count records how many tickets still belong to the original assignment. While a ticket waits, later arrivals can never get ahead of it.

A single bit changes on publication. Ask whether, whenever the queue is nonempty, that bit eventually changes. Because each publication takes the oldest ticket, repeating this argument at most twice retires any particular pending ticket in this model. A refusal can change a different bit but leaves the order, assignment and both tasks intact.

The [repeated-call test](../04-bench/automatic/core-linked.test.mjs) compared the first publication with the recorded SQLite order. In the separate Lean review both earlier routes were answered and two new routes were waiting. The finite argument covers two caller addresses. The proof about recorded routes also needs distinct attempt identities.

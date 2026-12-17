# Why does service of the oldest cover every attempt?

17 December 2026

For the ordered TLA+ model, service is a reply to the oldest attempt or
an entry that cancels it. I wanted a reason this is enough even if
the same state can retry indefinitely. A few queues that drain under
TLC would be weak evidence for a rule about every future ticket.

The [Lean proof](../04-bench/parallel-replies/lean/README.md) follows
a ticket by position. A younger reply can never move it back. Each
service step removes the ticket or advances it towards the head.
The proof covers arbitrary finite queues and infinite histories with
fresh issuance identities. It also shows the converse. The compiler's
per-state fairness groups and a single service clause agree here.

[Two infinite examples](../04-bench/parallel-replies/lean/Controls.lean)
separate this from requiring any reply or requiring a direct answer
to the oldest request. Both alternatives can change the result.
All thirteen checked conclusions reported no axiom dependencies.
An extra claim about permanent starvation makes its temporal case
split explicit. Repeated service labels suffice for that split.

We still check the generated equations, graph, selected attempt and
actual SQLite settlements separately. Lean assumes the queue rules.
It cannot make an absent worker service the queue, and every issued
attempt retiring still allows an endless business process.

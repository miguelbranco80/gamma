# A tight payment bound

Two counters agreeing would still leave a question. What if the application
and the new observer both lose a request on the same transition? I tried
counting something else on the ordinary graph, before attaching the policy.

A payment newly pending in the outbox costs one. I checked the assignments
on those edges and the six transitions where a payment remained pending.
Five advance the clock. One drops a replayed approval. All preserve the outbox.
A replacement would invalidate this way of counting.

The [certifying algorithms study](../02-studies/verification-coverage.md#checking-a-result-without-repeating-the-search)
suggested saving a number per vertex. Lean checks an inequality on each
edge and an actual walk attaining the bound. Both claims about the
[82-state graph](../04-bench/counter-proofs/README.md) checked without
axioms. Adding an edge back from the fifth request broke the inequality.
Citing a missing edge broke the witness. Both versions of TLC gave the same
Lean input in this run.

The useful distinction is between distrusting the search and distrusting
the graph. The proof settles the former. TLC, the compiler and the decoder
still decide which graph reaches Lean. The independent source checks,
SQLite executions and bad exports remain important.

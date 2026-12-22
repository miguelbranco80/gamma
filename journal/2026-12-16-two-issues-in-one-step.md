# Two requests in one step

16 December 2026

Before allowing two reads on the same operation I tried to predict what the proof of their maximum would say. With the old code all three answers could agree on one. The compiler assigned edge weight one whenever the operation appeared. The [reader](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/bounds/certificates.mjs) also tested list membership. So did the [Lean definition of a walk](../04-bench/automatic/bounds/Bounds.lean.in). For graphs the compiler previously accepted, those definitions were sufficient. Removing the overlap refusal alone would have made their shared assumption false.

An edge now costs the number of issued requests. The same applies to creation. The remaining work from any snapshot is bounded by the largest edge weight times the length of a simple path when the maximum is finite. A reachable cycle of positive weight still gives arbitrarily large finite counts.

I repeated the three-vertex graph test with triple weights, reran the finite and unbounded controls and changed only the initial commands given to Lean. The edited list duplicates a request that the proof expects once. Lean rejected the proof even though the operation names did not change.

This prepares the counters. Representing the second **pending** request and showing exactly when it disappears are separate obligations.

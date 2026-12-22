# Checking a maximum without guessing the number

16 December 2026

The Rust inspection learns that the payout can issue five payment requests. Trusting this result requires two answers. Did we count the right actions? Can some long execution exceed the number even though a short test cannot?

A [second reader](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/bounds/archive.mjs) reconstructs the charge on each labelled edge from the exported model. Occupancy alone would miss an action that consumes a reply and queues another request for the same operation. We then give [Lean](../04-bench/automatic/bounds/Bounds.lean.in) the graph, remaining budgets and witness paths. At every step the old budget must cover the new budget plus any send. This works for paths of any finite length. A witness must actually reach the claimed count. In the other direction a loop that charges at least once can exceed any proposed limit.

I reran the [corpus](../04-bench/automatic/bounds/README.md) on 22 programs without claims. Four issue no requests. Lean accepted two statements each for 25 finite maxima and one each for 26 unbounded counts. All 76 axiom audits were empty. Corrupting the archive and supplying a false proof input both failed.

There is still a gap from a model path to an execution with real data. A maximum is tight for the exported graph. A request count tells us nothing on its own about how many times an external service commits.

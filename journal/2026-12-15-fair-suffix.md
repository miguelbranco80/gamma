# Which infinite retries are allowed?

[The missing outer always](2026-12-15-always.md) made it clear that confirming only invariants was insufficient. The [second check](../compiler/src/verify/coverage/progress.rs) now reads temporal rules directly. It uses the graph from TLC. It gets weak fairness from handlers, timers and source declarations separately from the generated fairness expression.

In a six-state example the only response that finishes the job is `Ok`. A timeout immediately starts another request. Ordinary delivery of some response therefore permits an infinite sequence of timeouts. I changed the export to promise `Ok`, changed the target of the progress rule, and removed the outer repetition from a state condition in separate runs. All three passed ordinary TLC with twelve transitions. All three disagreed with the source check. Adding an explicit success promise to the source passed both checks.

The [cycle calculation](../02-studies/verification-coverage.md#infinite-paths-in-a-finite-graph) considers the possibility of waiting forever, including at a single state. For weak fairness an action available only by leaving the loop still matters. For nested temporal rules, a promise cannot justify itself forever by pointing at the next position.

[Two small oracles](../compiler/src/verify/coverage/progress/tests.rs) checked 4,096 graphs with a fixed response rule and eleven formulas over 27 deterministic graphs. The first comparison initially required a particular first failing position. A suffix can already violate a response before the triggering state appears. The oracle now checks the verdict and whether the reported suffix can reach that trigger. The two searches still share the finite states and their labels.

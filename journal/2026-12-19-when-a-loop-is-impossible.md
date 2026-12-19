# When a loop is impossible

19 December 2026

I tried the [counter](2026-12-19-how-many-turns.md) again with a limit of five. Three turns ran. The infinite loop still made no sense. This makes using replay as the test for keeping or discarding a model counterexample particularly tempting and particularly wrong.

The new [refinement](../compiler/bin/core/separate.mjs) takes the decisions in the reported cycle and asks a Horn solver to separate a longer prefix from its continuation. In the limit-two case, the useful tests were whether the stored number exceeded zero and whether it exceeded one. These statements are false on some visits to the very same state. Adding them as invariants would have been unsound.

Instead the solver has to explain how the initial decision establishes a fact, each next decision establishes the next fact, and the last would have to establish false. I rechecked these implications on the full decision formulas. Giving the checker a string of true statements failed at the last implication.

Gamma now divides the model by the truth of each test. Every old row must still exist when we erase the new distinctions. Only the impossible combination has to disappear. TLC and a separate graph check then run again. Both counted examples finished in the refined model with advancing time. Passing a Boolean between two states worked too. A one-line change that kept the flag set looped in the model and in three concrete turns.

The [controls](../04-bench/automatic/core-temporal.test.mjs) preserve these distinctions. The method has a budget and can miss a useful predicate. It cannot turn a failed search into permission to erase behavior.

# Give the decision a name

16 December 2026

For the archive desk, `has_key && may_open` rules out a stop where the desk opens without a key. We extracted the decision into `can_open(answer)`. The executable still did the right thing. TLC could now report the stop.

The [model exporter](../compiler/src/codegen_tla/helpers.rs) can evaluate a local Boolean helper with its arguments. Discovery of interesting reply fields and the later choice of a branch use the same evaluator. The callee gets a fresh scope. Unknown inputs stay unknown. For `if has_key { may_open } else { false }` we still know the answer with no key.

In a separate check of the sixteen Boolean functions on two inputs this refactor previously introduced 64 extra results for the 64 inputs. All are gone. SQLite produced the expected answer in all 64 cases. The inline and extracted models matched byte for byte. The 22 stripped programs kept their 429 states and 1,450 edges.

The [negative controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/joint-replies.test.mjs) still find a real stop after reversing one test. One field in the history and four in an individual choice remain independent limits. Extracting a helper returning an entire enum is a different problem.

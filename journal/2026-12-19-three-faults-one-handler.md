# Three faults in one handler

19 December 2026

I tried a handler that computes `n + 1`, then divides either by `n` or by the result. The two divisions have the same label and source line. There are three different ways to fail. We reported three possible sites and three real rollbacks. Reading the traces showed an overflow, a zero divisor and the same overflow again. One of the divisions had never run with a zero denominator.

The [search](../compiler/bin/core/search.mjs) now gets one extra try to isolate a check. This is a preference. A sibling can be inseparable or unreachable, and the order of fields in a generated validator can differ from source order.

The [diagnosis](../compiler/bin/core/failure.mjs) starts again from the arguments delivered by the runner, including stored state and time. For each applicable check, Z3 asks whether the observed values allow a failure and whether they allow an alternative. We attach a rollback to a particular check only when it is forced and every competitor is excluded. That describes a check in the projection. It neither pinpoints an instruction within a complex expression nor certifies the projection itself.

The [test](../04-bench/automatic/core-failures.test.mjs) now reproduces all three inputs. Giving two divisions the same denominator preserves one real rollback with two candidates. It still fails inspection. Editing just the recorded branch also fails reproduction.

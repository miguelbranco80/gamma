# A printed answer can outlive the solver

Reviewing the final evidence path exposed a concrete distinction in Node. A process killed by a signal can have a null exit status. An old check for a falsy status admitted that case. If the process had already printed the expected lines, the comparison of the lines alone could not detect it.

The [shared invocation](../compiler/bin/core/solver.mjs) now requires a normal zero exit, no signal, no process error and no diagnostics. The proof driver, candidate search, refinement checks, guard readers and replay proposals all go through that boundary. Their budgets and interpretations stay separate. In particular, a partial candidate search can lose guesses. Every surviving fact still needs a complete final certificate.

The [control](../04-bench/automatic/core-proof.test.mjs) writes the same plausible answer to stdout before a successful exit, a failure, an interruption and an error diagnostic. Only the clean result is usable. Separate tests keep malformed and truncated batches out of the final check. This closes a way of accepting incomplete evidence. It provides no guarantee that the solver itself is correct or that the compiler asked the right question.

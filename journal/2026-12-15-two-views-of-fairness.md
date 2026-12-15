# Two ways to check the same progress claim

The exporter and progress audit both used the bit that distinguishes fresh
attempts. A bad analysis could omit the bit from both and get two matching
answers about the wrong schedule. The [new control](../compiler/src/verify/coverage/tests.rs)
removes the entire generation, including the expected update. Ordinary TLC
accepts eventual completion. The independent progress check still finds
a fair violation.

The [Lean lemma](../04-bench/counter-proofs/Generation.lean) compares two
statements about an arbitrary infinite sequence. One rules out a permanently
eligible, unanswered request that is never cancelled. The other checks weak
fairness of answers separately for each value of a Boolean mark. The mark
must remain stable while the same eligible request waits. A cancellation
without service must flip it when eligibility continues. Lean established
equivalence under those hypotheses and checked two examples showing why
the hypotheses matter. All three declarations report no axioms.

The [Rust check](../compiler/src/verify/coverage/progress.rs) now recognizes
the end of a wait from the input and the program’s commit. Even a labelled
self-loop can replace a real request. The [TLA+ model](../compiler/src/codegen_tla/attempts.rs)
continues using generations. These paths still share the extracted
decisions. A proof about infinite sequences cannot establish that those
decisions represent every SQLite execution.

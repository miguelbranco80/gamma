# The brief is one history

18 December 2026

At the [start of the shuttle study](../04-bench/automatic/shuttle/README.md#read-the-change-through-to-the-depot), booking the original number and ordering every seat on the bus produced identical short reviews. Each order requires different reasoning. We now derive the launch value, handled corrections, condition for ordering and the test on the final receipt in ordinary review.

The [short reading](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/correction-text.mjs) uses a single sequence. One early rendering added an unrelated example with different counts immediately below the new one. It looked like a continuation of the same trip. The short version now keeps the common prefix together with alternative confirmations. The default detailed output still includes the other evidence.

Even shortening a condition needs care. If an accepting receipt must equal both the corrected quantity and the order, is matching the order sufficient? It might be possible to match one after the two diverge. We remove a comparison only after a separate query rules out that possibility for the selected exit.

[Reproduction](../04-bench/automatic/shuttle/README.md#read-a-single-program) uses unannotated files. The first four statements distinguish the five deliberately changed rules from the base. Choosing the correct one still belongs to the school. The next test is a held-out program family that played no role in designing these questions.

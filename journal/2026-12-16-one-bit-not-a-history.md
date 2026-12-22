# One answer can change a later decision

16 December 2026

The [archive example](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/saved-replies.test.mjs) receives a verdict with two Boolean fields. It copies one into a waiting state. A caller arrives later and the answer decides whether to open the archive. The ordinary model forgot which value arrived and allowed both outcomes. An independent policy that recorded the verdict was more precise and could fail the graph comparison.

We now [follow the data](../compiler/src/codegen_tla/reply_inputs.rs) from the guard back through the saved flag. A unique direct reply field can split the ordinary input. The model only remembers history when the owner asks for history. Both versions of the archive have six states, eight edges and one fairness group. A different field in the policy still fails the comparison.

Counting states would miss a particularly cheap mistake. Negating the answer preserves the set of states, yet the same answer now opens the wrong door. The execution check follows the selected field as well as the resulting state. A separate SQLite edit changes the flag after commit and breaks the expected public result.

The 22 stripped examples generated the same TLA+, configuration and graph files as before. That makes this a new case to keep in the suite.

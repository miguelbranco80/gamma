# What does the counter actually count?

16 December 2026

A graph with a path of five payments and no path of six is useful. It still leaves the question of whether the graph got the updates right. We tried [inferring facts directly from the program](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-stays-true-across-any-number-of-steps). The inputs to this pass are checked decisions. There is no owner policy, trace, proposed retry count or graph.

On [payout](../04-bench/exp2-payout/payout.gamma) the new proof found a reason. In three states the saved number equals the number of payment requests queued since creation. In the state that can retry, it never exceeds four. A [one-line edit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/induction.test.mjs) resetting the count loses both the equality and the bound. Moving the guard yields a proof of six. There is no contradiction in a six-attempt program.

Twenty-four of the 25 finite maxima on the [stripped corpus](../04-bench/automatic/bounds/README.md) matched directly. The last answer took an observation about dispatch. The parallel program will ask for more work on every successful fast reply. Giving the pure decision the same reply twice produced two requests. SQLite rejected the duplicate. We kept that condition visible.

The final solver query rechecks initialization and every step with only the retained facts. Changing a claimed bound to zero broke that query. Corrupting the separately reported number broke the execution check. The earlier record and clock errors show why the latter check matters. Both proofs still depend on a correct translation.

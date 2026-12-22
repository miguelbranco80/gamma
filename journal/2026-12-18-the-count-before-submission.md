# Which count did the desk submit?

18 December 2026

Suppose the bird desk faithfully displays exactly what Atlas stores. Could it still have dropped a correction? Yes. I replayed the [three Census versions](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#did-the-correction-reach-the-command) through a restart and an interrupted submission. The desk, receipt and independent Atlas store agreed. The counts were 2, 1 and 3 respectively, on the same history.

The new comparison keeps track of both the first and previous matching submissions. For each successful queue it checks the current reading, which earlier one matters, and what must differ about their identifiers. No rule is supplied. An implementation that fixes the original reading and one that accepts corrections now give different descriptions. Reversing the arithmetic in a proof allowed a counterexample.

A warehouse makes the distinction useful in the opposite direction. A repeated scan with the same badge should leave the original number intact. In that setting retaining the first reading is intentional. We would have been wrong to turn the loss of an update into a blanket error.

Across 34 historical files, 31 yielded a rule. Some edits preserve the amounts while changing something else important. The historical test fixes the two populations and checks the number of solver answers and real executions so that dropping a difficult case cannot quietly improve the result.

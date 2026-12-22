# A faithful copy of the wrong text

18 December 2026

Take the room confirmation. Swapping the last two pieces of the text in the solver affected neither the condition nor the public view comparison. The program saved a string. The view returned that exact string. Both comparisons had done their job.

The [assignment controls](../04-bench/automatic/assignment-words.test.mjs) now check the string construction itself. We also changed the order of the payout key and the final pieces of a Pi message. All three examples still chose the right exit.

Giving each append a fresh value in the scalar plan preserves the freedom to reason about a value without assuming anything about its content. A separate check relates a returned value to its inputs. This exposed an old test that expected the ordinary scalar plan to omit a field. Now both plans can compare the room description. We delete it deliberately on the direct side, then on the recovered side, and require rejection in both plans. Removing the append relations leaves the question open.

The count of open assignments reached zero on the 250 programs. The [audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-projected-values-are-still-open) spells out the denominator. It says nothing about a local reply body the comparison never listed, or whether a real caller can supply every input.

# When left needs right

18 December 2026

The [scheduler](../04-bench/automatic/night-plan/README.md) uses
automatic **or** manual guiding. That led to a finite question. Take
every possible rule on two flags and put any two of them on the
direct and lookup routes. An [integer table](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/all-pairs.mjs)
can tell us exactly when changing one field should separate the
answers.

Of the 256 pairs, 224 have at least one common answer and one
difference. We counted 480 distinct combinations of starting outcome,
changed field and affected route. The original comparison found 416
and missed something in 44 programs. The first complete miss involved
a rule that excluded only left on, right off.

A successful entry may require right whenever left holds. The
[checker](../compiler/bin/model/prerequisites.mjs) now asks that question
in both directions. It spends spare capacity after existing comparisons.
Every proposed implication still has to pass the independent final
solver query. Reversing each of two implications made the query fail.

The [second run](../04-bench/automatic/receipt-study/README.md#two-flags-and-every-pair-of-rules)
found all 480 distinctions under both losses. The experiment says
nothing about three interacting flags. It also makes the starting
condition visible. Sixteen pairs always agree. Another sixteen
always disagree. Neither set admits an edit starting from agreement
and ending in disagreement.

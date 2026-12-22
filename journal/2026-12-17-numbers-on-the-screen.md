# Which numbers did the screen promise?

17 December 2026

The [cleanup board](../04-bench/litter/cleanup.gamma) displays zero
teams in some states and a saved count in others. The copy check could
follow a saved count. A literal zero had no corresponding copy. Nor did
it need an unbounded integer in the finite graph.

The compiler now exports [direct literals](../compiler/src/verify/projection/view_copies.rs)
with a view, state, source location and path in both the control archive
and the decision plan. The [execution check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/public-copies.mjs)
compares those answers on the state visible after automatic replay. The
solver can separately ask which state a reply reaches.

In the [fixed-model tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/public-answers.test.mjs),
changing a nested field from 73 to 74 or an entire answer from 42 to
41 exposed the difference. Changing a calculation hidden in a helper
did not. This check recognises text, flags and safe integer literals
directly in the arm or its record fields.

The 22-program corpus includes 12 programs with public answers. All
68 literal rows appeared in the 45,287 comparisons. The [audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/public-audit.mjs)
changed one expected literal at a time. All 68 changes disagreed on
replay. The existing 132 model answer substitutions and eight changes
of copy source still disagreed. Regenerating the archive and executable
from one wrong business rule can still leave both in agreement.

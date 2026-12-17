# Should a name change the proof?

17 December 2026

In [Saturday's cleanup](../04-bench/litter/README.md#naming-the-route) a
reader gave the chosen route a name. The two versions call the same
function with the same number of people and the same flag. The compiler
could already move a simple copy into a command. It stopped too early
when that copy went straight into the argument of a helper.

The [comparison](../compiler/src/refine/normalize.rs) can now follow an
unannotated local read there, including a call in the next initializer.
A validated read cannot fail. The call stays in place, including the
order of the other arguments. Substitution stops at the next binding.
Rechecking the programs catches a read left behind.

Both directions give a proof. The [tests](../04-bench/automatic/helper-arguments.test.mjs)
also ran both versions for all counts from zero through 120 and both
routes. Across 484 starts the 480 texts and four empty days matched the
independent expectations. A different operand, a shadowed name, a later
use and a possible division by zero still block a proof.

Six of seven matching rewrites now pass. The other one, h17, gives
a handler to an event the machine ignored. The observed board stayed
the same. Our progress result now assumes the organiser eventually
stops making that choice. Keeping that difference visible matters
even when the finite examples match.

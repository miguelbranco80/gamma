# The equation belongs to the owner

The [first warehouse proof](https://github.com/miguelbranco80/gamma/blob/91c8616d/04-bench/exp17-computation/stock.dfy) asked its author to walk over every input history. That looked like unnecessary work. I moved the induction into a template and generated the cases from the events. For this form of conservation the warehouse now needs five lines defining its total. An hourglass needed one.

The second machine also taught us something about proof shape. I broke the initializer so it started empty whatever quantity the user requested. A separate lemma about the initializer timed out. The same equation as a postcondition on the initializer gave an immediate explanation. No assumption or claim changed. That is why the [driver](../04-bench/exp17-computation/prove.mjs) checks the failed condition and treats a timeout as an unsuccessful experiment.

Both machines have one initial quantity and one state with pure updates. Counting grains cannot tell whether the hourglass turned over. Counting units cannot tell whether we cancelled the right order. The useful generalization is the step from an application equation to an argument over histories. The [design question](../03-designs/computation.md) is how to give that argument and the executable decision the same meaning while keeping the visible claim short.

# Does the same loan close whichever reply arrives first?

17 December 2026

The SQLite example showed one unfortunate order. Can changing the input values or choosing the other initial request change which loan closes? For this program we can answer from the checked decisions.

The compiler already associated distinct construction sites with distinct whole handles. A previous summary kept only the common information across all incoming writes. The [new check](../compiler/src/verify/forward/identity/initial_pair.rs) keeps the issuing positions, follows the field read for each send and substitutes the saved handle back through the next state. Either immediate `Filed` closes the loan in `First.a`. The new write uses `First.b`. An immediate `Filed` on that write closes the loan carried from `First.b`.

A [separately labeled program](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/ownership-initial-pair.test.mjs) agreed in 32 runs. We varied send order, the slots, the close and equality of the codes. Four edits to the reported proof disagreed with replay. Changing a timeout alone still allowed the handle proof.

The timing qualification matters. In a version that swaps loans on timeout, the first request expired at three seconds while the second still had time left. Its answer closed the other original handle. That run begins with a different decision sequence. The source conclusion explicitly excludes it.

This is a local result about successful decisions. The general overlapping-write diagnostic remains.

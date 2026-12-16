# One ending, two answers

16 December 2026

The [result desk](../04-bench/automatic/witness-source.test.mjs) always finishes. To print “no” it needs an integer smaller than five and greater than seven. TLC can pick a branch without supplying that integer. Checking whether `Done` is reachable therefore let the witness through.

The [source check](../compiler/src/verify/witness_source.rs) now considers the named result inside the final state. It evaluates all the projected fields of one answer against the same constructor. Before rejecting the witness it needs a proof against *every* candidate, including a second state or result that prints the same words. A missing projection stays open. The archived model path is still useful when it picked an impossible alternative.

We changed one conjunction to a disjunction and got both replies in the actual store. Flipping the asserted result in the proof file also broke the exclusion. For a separate [finite test](../04-bench/automatic/witness-results.test.mjs) we generated all sixteen predicates of two flags. Sixty-four SQLite starts produced thirty of the thirty-two different state and result combinations. The check ruled out just the other two.

An open result needs a different kind of evidence. We still want to see real inputs, replies and committed states for the witness that a human is reading.

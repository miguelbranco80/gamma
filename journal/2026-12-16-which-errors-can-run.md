# Which errors can run?

16 December 2026

Consider `p == 0 || checked(p) > 0`. The function on the right rejects zero. Can it report that error here? Zero is the one case where the program skips the call. An unused argument can have the opposite surprise. A call to `two(p, 12 / p)` can fail at the division before either parameter gets checked.

We added the conditions for reaching an error to the [order proof](../compiler/src/refine/scalar/records/order.rs). It tracks branch choices, earlier bindings, earlier operands and parameter checks. It can skip a cause it cannot explain. A proof still has to account for every pair of failing inputs.

We ran [three experiments](../04-bench/automatic/refine-error-matrix.mjs) with 253 pairs each. The original set kept its 61 proofs and 192 replayed changes. In the second, 42 of the 43 open comparisons now have proofs. The remaining pair can reject −1 or −2 as a natural number. Today's message omits that value, but the check deliberately requires a match. In the last set, changing argument evaluation order yielded 81 proofs and 172 changed errors.

The independent SQLite clients agreed at every reported input. The solver checks the legal input domain of each covered calculation. Neither observation makes a function that always fails useful.

# What if we move the clock?

18 December 2026

The [new control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/view-witness.test.mjs) holds one receipt fixed while changing the path to a public title, flag and timestamp. Running both decisions at the same instant erases the delay. Keeping the old flag through a transition erases an assignment. Reversing a concatenation in the model makes two different titles look identical. We deliberately made each change in a solver script and obtained three false equalities. The generated client contradicted every one, along with a false implication about a title.

A [larger run](../04-bench/automatic/receipt-study/README.md#how-do-we-test-the-display-proof) uses the same reply on both paths for 48 programs with four public fields. It includes empty and non-ASCII text, negative times and values, competing saved fields and helpers. No supported conclusion conflicted with a committed display over 1,536 histories.

Two programs in each initialization mode exposed an avoidable limit. They regrouped three words or appended the empty string. All the corresponding results agreed. The solver only knew that identical operands in the same order give identical results. Swapping two words can really change the title. Regrouping them cannot on successful reads. We should test both sides of that distinction.

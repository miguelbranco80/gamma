# Keeping the pieces in order

18 December 2026

The display audit left four ordinary rewrites open even though all the concrete outputs agreed. The same pieces were being put together in the same order. One side joined the last two first, or inserted an empty string along the way.

The [shared equations](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/text-equations.mjs) keep the original operations, including cancellation at a known end. They also give the prover a second spelling that puts the parentheses in the same places and drops known empty strings. A repeated expression can grow exponentially when expanded. Stop expanding after 64 pieces or a 64 KiB allowance and keep the original reasoning.

[Lean](../04-bench/automatic/TextAssembly.lean) checked six results without axioms. They concern lists of code units. They do not verify the JavaScript translation or the solver. The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/text.test.mjs) remove individual rules and lose the corresponding proofs. A different order still admits a difference.

Running the [same audit](../04-bench/automatic/receipt-study/README.md) again gave 22 agreements, six guaranteed differences and 20 open cases. Across 1,536 SQLite histories the actual client displays still agreed with all 1,640 proved directions. Nobody had to annotate the programs to get the four additional answers.

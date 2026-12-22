# Keep the calculation small

17 December 2026

The operator wrote eight short assignments. Expanding the intermediates
into the equation for the final timing difference produced a tree that
took 43,740 characters of JSON. The status which depends on that
difference exceeded the reader's budget. The [old review](../04-bench/exp13-radio/reading.md)
did not tell the reader how either fade was chosen.

[Keep one definition](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/shared-calculation.mjs)
per shared calculation. Use a source name as a hint, choose fresh
internal symbols and rebuild the equations from their published terms.
Check that every proposed intermediate is safe and equal to its
counterpart, then that every output agrees on the selected branch.
The replay evaluates the displayed calculation independently with
integers and compares the fields in SQLite.

All seventeen known versions received the four previously missing
equations and a real publication. Each certificate ran again through
Z3. One edit now reads `raw − first − first − slot`. Another tests
`drift < -1`. Both have perfectly good proofs. The proofs tell us what
each program computes.

The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/shared-calculation.test.mjs)
include a packing rule that doubles a number eight times, a possible
overflow disguised as an algebraic identity and a stored result changed
after the decision. The next question is whether the arithmetic itself
suggests a stronger, testable explanation of the two numbers selected.

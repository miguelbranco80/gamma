# Does any lower number work?

17 December 2026

We could already prove that the crew cannot receive another order
after the largest possible notice. The example of an order at zero
did little to answer the obvious next question. Is there another
place where the caller gets stuck?

The [second proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/caller-complement.mjs)
has to propose one call and establish that it works everywhere
outside the closed wait. In the original program, take the stored
notice plus one. For the single-order edit the only other possible
value is zero and a notice of one works. The rule applies even if
a long replay got us here, once the machine is idle.

An early assumption could have made the result worthless. The
handler's typed input cannot contain an overflowing number.
Assuming that domain before checking the addition loses the
counterexample at the maximum. We now check the proposed arithmetic
first. A [negative control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/caller-complement.test.mjs)
keeps a second barrier hidden beyond the obvious one. Removing the
overflow check in a scratch build let that control through.

Across 23 versions we reran 41 certificates. Nineteen admit the
next number below the ceiling. One admits just the initial order.
The remaining three have a concrete way past the original
boundary. A thermostat with a restricted input range also admits
a fixed temperature for a whole interval of waits. None of this
requires a caller to act or an external service to respond.

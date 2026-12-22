# When one pixel makes the difference

16 December 2026

Both readers missed a change from rounding down to rounding to the nearest pixel. The original [album](../04-bench/auto-holdout/pocket/README.md#what-is-the-size-rule) report told them that the arithmetic was safe and that a starting value affected the dimensions. That information left both policies plausible.

We tried to reconstruct a [small family of formulas](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#how-much-does-each-number-shrink) without supplying a ratio. Equal large inputs suggest a cap. Two small inputs expose a swap. A very thin shape exposes a minimum. An exact half above that minimum distinguishes rounding rules. Then compare cross products across the full validated domain and require fresh runs with the actual dispatch guards. The formula includes what happens when a picture already fits.

Fifteen album versions now produce rules. The sixteenth has the original zero-width bug. A [quota experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/scale-law.test.mjs) exercises the same reasoning with unrelated names and limits. We introduced a wrong answer on one input pair outside the probes. A solver found an exception. Changing a queued request or the adapter argument undermined the replay independently.

The compiler can now tell a reviewer precisely how numbers are rounded in these programs. Nobody has to write out the cross products. An owner still has to say which rounding rule they want.

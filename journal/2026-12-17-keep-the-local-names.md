# Keep the local names

17 December 2026

The [workshop](../04-bench/exp14-split/README.md) was easier on the
formula reader than the [mix desk](2026-12-17-do-not-inline-the-calculation.md).
All four output expressions fit individually. The first displayed
line for the aisle repeated the calculation of total seats three
times. I found myself comparing parentheses to check whether the
three copies were actually the same.

Allow the [shared calculation](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/shared-calculation.mjs)
to propose a shorter version even when we already have an answer.
Check the new equations and all of their intermediate results with
the same obligations as before. Keep the old answers if sharing fails.
This also lets the replay search discover the two actual labels
inside the only terminal exit.

With the same inputs, the original workshop decision row went from
828 to 506 characters. All eight versions now name seven numbers
and have both labels exercised in SQLite. The [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/shared-calculation.test.mjs)
withholds the name hints from the same checked handler and confirms
that all four previous answers are still available.

The length of the display is a useful regression check. Whether a
reader notices a one-seat discrepancy more often with these names
will need a separate comparison.

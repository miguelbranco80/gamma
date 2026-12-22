# Six books, seven does not

18 December 2026

We knew a quote for two copies could become a booking for two when the customer had saved one. Could the amount also decrease? Could the difference be bounded even where equality fails?

I [compared the actual booking with the saved order](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-press-increase-the-order) at every issuing site. In 22 historical versions the existing record check had already proved equality. The remaining edit accepts the same artwork without requiring the same number of copies. Both presses can get one, two or three copies booked on a saved order of two. The extreme inputs also went through in the simulation.

A less obvious result concerned a tolerance of four extra copies. For an order of two the simulated adapter received six. A quote of seven produced no call. At the opposite end the comparison must evaluate the saved value plus four. When the value is three below the maximum, that expression cannot return a Gamma number and the machine stays in the previous state. Let an earlier condition bypass it and even the largest order can admit a quote of zero.

This is why the [source comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/request-direction.mjs) retains the conditions under which arithmetic actually runs. Checking every expression unconditionally would have given a stronger and false lower bound.

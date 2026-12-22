# A return is a credit

18 December 2026

A [headset desk](../04-bench/automatic/headsets/README.md) starts with ten. A visitor asks for six and leaves with two. Someone offers to return two and the locker takes one. Which two numbers changed the stock?

The previous calculation could ask which amount to subtract repeatedly. It could not deal with a deposit or a balance split into free and reserved units during a loan. The [new check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/reply-balances.mjs) tries both signs, saved amounts as well as incoming measurements, and a sum of two saved fields. It also derives supporting inequalities needed to establish that a return fits. It checks every branch of the selected transition, then rechecks the result for all steps together.

The original calculation gives nine. Charging the reservation gives five. Crediting the entire offer gives ten. All three stay within the opening stock. An upper bound alone cannot distinguish them. A fourth program safely omits the figure while waiting because it only enters that state at zero. Let it enter at one too and the proof disappears.

[Five mutations](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-balances.test.mjs) of the archived proof admitted counterexamples. We can describe how this program accounts for its replies. Which quantities ought to count and what actually left the locker are separate questions.

# How many spaces did we actually reserve?

17 December 2026

[The first readers](../04-bench/grain/README.md#first-reading) both spotted R15. But the report showed a lab result with zero moisture and a failure to reserve zero spaces. It left out the starting weight of 1 kg. Fixing only the rejection would leave most loads short.

I ran [all 44,000 allowed weights](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/grain/rounding.mjs) for a matching lab reply against each generated machine. Both ways of rounding up agreed throughout. R15 rejected the first 99. Of its 43,901 successful decisions, 43,461 requested too few spaces. The error survives well beyond the boundary the guard caught.

The [new check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#how-many-whole-spaces-will-the-yard-reserve) inferred rounding up for the original and rounding down for R15 from the program alone. A small solver query asks whether any successful request from that handler breaks the proposed remainder bounds. Separate guarded SQLite runs have to exercise exact multiples and actual rounding. The short report now preserves a small failing refinement replay including the launch. A failed review can still give a useful rule for the requests that get through.

[Controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/round-law.test.mjs) include a rare exception, a changed adapter and equivalent formulas with different intermediate arithmetic. A fixed fraction of one scalar is a deliberately small target. The checker relies on the compiler's scalar projection. It cannot infer that a space holds 100 kg or that the operator promised enough spaces. Those came from the yard.

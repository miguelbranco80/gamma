# What we can say about joined text

16 December 2026

A room reservation can print the same message after a direct reply and a lookup. The task combines room, slot and customer with some words. The scalar model gave each assembled string an independent value, so the solver was free to invent a difference.

We need very little about strings to fix this. In [the receipt comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/receipt-equation.mjs) two joins of the same pieces in the same order have the same result. We use one shared function in the three copies of the program. We allow collisions. For instance, “ab” followed by “c” and “a” followed by “bc” actually do give the same result. We make no promise that an arbitrary string computation succeeds.

[The tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-variants.test.mjs) drop the join equations, reverse the operands, and change just one hidden identifier on a rare branch. The two previous tests that expected an unsupported result now demand an actual proof for identical joins and a real SQLite difference for the changed member.

Across 99 programs we now have 63 agreements and three observed differences for the 66 timeout comparisons. Reopening gives 62 agreements and the same three differences. One pair is still missing on that route. These counts describe comparisons we could start, not every possible reply.

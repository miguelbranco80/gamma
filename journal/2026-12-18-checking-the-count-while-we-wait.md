# Checking the count while we wait

18 December 2026

A balance can be wrong in the middle even when every customer sees the expected answer at the end. A reservation temporarily splits a single number in two. The next successful answer can hide a missing part if it supplies a replacement.

For each [generated execution](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/reply-balance-audit.mjs), keep two integer totals, one for credit and one for debit. Check the saved fields before and after every step, including ignored and deferred inputs. The observer does not evaluate a solver formula. It follows the proposed accounting and checks the actual values. Independent device histories still matter because these executions and the source proof share a compiler.

[Five changes](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-balance-review.test.mjs) to the inferred equation each produced a replayable disagreement. We changed a debit to the requested amount, a credit to the offer, the sign of a debit and the two ways of representing a waiting balance.

The one-file review now names both changes and the reservation split when the executions exercise them. A weakened capacity check leaves the arithmetic intact. A further edit reaches an out-of-range value. The failed refinement takes priority in the short report even when the equation holds on every successful commit.

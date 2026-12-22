# When does approval disagree with the request?

17 December 2026

I changed only the payment calculation sent to the bank. Both versions of the fee had the right type. Both requests used the correct payment ID. Approval used integer division by a hundred, while posting added one before division. A replay already showed a mismatch. Could Gamma say when it happens?

The [new comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#when-do-two-calculations-disagree) isolates the shared launch input and considers every site issuing either request. The difference is one in the fee and minus one in the net precisely at remainder 99. The checker replayed 99, 199 and 100. Altering just the claimed remainder in either solver file makes the proof fail.

I then gave the comparison only a matching exchange from a print service. The search found the exceptional remainder 136 modulo 137 and confirmed it twice in SQLite. A retry with a different formula, an extra exception, or a corrupted request removes the conclusion. The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/request-comparisons.test.mjs) cover signed truncation as well.

The scope is small. Of 52 programs the [audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/request-comparison-audit.mjs) found six with multiple numeric operations, four with relevant exchanges and two where the question fit. Both unmodified payment versions gave exact agreement. The repeated proof needs neither a business theorem nor a second release. Deciding which charge the customer authorized remains a separate question.

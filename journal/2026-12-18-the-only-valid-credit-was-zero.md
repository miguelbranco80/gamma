# The only valid credit was zero

18 December 2026

An independent attempt to break the [headset balance](../04-bench/automatic/headsets/README.md#can-either-change-be-nonzero) found a true but misleading equation. Make the desk reserve exactly one. Require the returned count to be strictly smaller. A natural number below one is zero. We could still report a debit and a credit.

The state proof already knew both reservations were at most one. The queries asking for a positive example ignored that information. Adding just those two bounds changed both answers from satisfiable to unsatisfiable. We now give the positive queries the certified facts at the waiting state. The universal checks of the arithmetic still run over their original domain.

The [committed test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-balances.test.mjs) tries 66 histories in both directions combined. An additional local audit across 330 histories reached Audit 320 times and kept the original value ten times. This still leaves a distinction between a permitted assignment in the projection and an executed debit.

We also changed a signed rule in a saved report and refreshed its JSON checksum. The renderer kept describing the changed rule as proved against the old script. The script now carries a digest of the actual rule and its source evidence. A consistent replacement of all artifacts remains outside that check.

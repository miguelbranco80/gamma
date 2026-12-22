# Which destination did we save?

16 December 2026

Both `Cancelled` and `Rejected` are legitimate endings after cleanup in the full [payout](../04-bench/exp2-payout/payout.gamma). Which one did we set out to reach? The code already records the destination as a named alternative. The checker lost that information at the last match, including two places where a different service might finish last.

[Keeping the tag](../compiler/src/refine/scalar/induction/variants.rs) gives four more necessary conditions in payout and two in the scheduler. A cleanup [fixture](../04-bench/exp2-payout/tests/fixtures/drain.gamma) stores only `ToRejected`. It can retry, but can never reach `Cancelled` from a fresh start. Changing one constructor reverses that result. An unrelated impossible payload in a different arm must never exclude a real reaction.

In the [independent checks](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/named-variants.test.mjs) we exercised both orders and both destinations in SQLite. In a second program we combined a stored packet and a new one, then asked the solver to disagree on each of 1,058 results or arithmetic faults. All real inputs remained admissible. None permitted a disagreement. On 22 stripped applications the four reported unknown match choices disappeared. This only measures those particular projections. Large types can outrun the available slots and a provider might never deliver a final reply.

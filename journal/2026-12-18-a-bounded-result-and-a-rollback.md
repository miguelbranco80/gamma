# A bounded result and a rollback

18 December 2026

The [inventory program](../04-bench/automatic/verify-evaluations.test.mjs) waits a month and divides by a saved count. TLC reaches Closed. On a real launch the count is zero and the transaction rolls back. It mattered which command a team ran. Review caught the failure while an explicit progress job passed.

The public [verifier](../compiler/src/verify/evaluations.rs) now checks the decision calculations alongside bounded liveness. It uses the checked program snapshot. Any subsequent execution has to match the build. A reproduced failure leaves the TLC result intact and stops the job. An unavailable analysis also blocks it. A finite failure is weaker than a proof that every exit must fail.

With no policy file I ran `--require Evaluations` on division by two. Changing it to two divided by the input supplied an actual failing zero. An empty inventory and a missing solver both failed. On the [payments Writer](../04-bench/exp4-payments/writer.gamma) the same option with `Live_find_receipt` proved all 52 listed checks. I reran both archived solver files. The main payout also lists 52. Its ten clock and string conditions still need a premise and the strict job would fail.

The option certifies a nonempty list. A calculation missing from that list is a different kind of bug. The next tests should look for an implementation that passes this check and still traps.

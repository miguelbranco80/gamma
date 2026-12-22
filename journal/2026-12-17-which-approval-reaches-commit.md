# Which approval reaches the bank queue?

17 December 2026

The last check to pass in [Payout](../04-bench/exp2-payout/payout.gamma)
enters `WaitingApproval`. A worker might never see that state. The
transaction can consume earlier approvals and commit in `Paying`.
Two examples could show this happening. They could not tell us whether a
third or a thousandth approval could issue a second payment.

The [new argument](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/remote-commit-proof.mjs) keeps
the position of the first caller to enter another state, the number and
source of new requests and the owner of the alarm. It checks every
possible step of a finite queue. In Payout that first entry cancels the
alarm and queues one bank request. The remaining approvals are ignored.
In the scheduler the first approval completes the instance and the
remaining approvals **stay in the inbox**. The argument depends on atomic
entry cancellation and normal queue order. It covers a successful commit
and leaves signature checks, individual amounts and delivery separate.

I ran the [decision view](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-the-reply-state-survive-commit)
on both applications. The audit rechecked 359 reply proofs and four
additional commit proofs. All 71 related tests passed, including queues
up to 67 inputs. A send on a stay defeats the new proof. A store that
loses a cancelled alarm only on a longer replay disagrees with the
predicted transaction and fails the check. Neither test needed a new
annotation in Gamma.

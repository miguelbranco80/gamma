# Can every example pass and an alarm still fail?

17 December 2026

I ran the same changed [payout](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-input-made-the-cancellation-roll-back) with two reviewers. At `ed79748` it returned `analyzed`. The universal check stayed open and twelve example decisions succeeded. This time the review stopped on a specific run.

Start with one unit and the ID `rare-☕`. At 30 seconds the payout tries to cancel both pending checks. The second cancellation fails `compliance_target`. SQLite keeps both original requests and the timer. An explicit cancellation fails the same way. Repeat after a passing budget reply and only compliance remains. Four refusals, with the same twelve successful examples.

The [search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/event-multiple-refusal.mjs) borrows the failed proof question. Ask for each active request to fail. Follow candidate histories from launch into an ordinary generated program, then replay them in SQLite. Match the input, state, attempted commands and rejecting guard. Compare the store before and after. In the [parcel control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-multiple-admission.test.mjs) the first wrong value enters through an earlier correction. Another control regroups text concatenation and leaves the proof open without a reproduced refusal.

I chose `review` for a confirmed rollback. There may be a reason to reject one caller. The owner should also know what happens when the timer fires. This search covers a direct decision. Failures later in a transaction and failures before guard evaluation deserve their own checks.

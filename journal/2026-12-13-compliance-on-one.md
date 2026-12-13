# 13 December 2026 — Compliance checked 1 and the bank got 100

A successful check sounded like a useful event to track until we asked what the service had actually checked. We gave a fake compliance service a reason to distinguish 1 from 100. The original rejected 100. Changing the amount in a single send to 1 got a payment for 100 through the fake bank. Changing only what SQLite saved for the compliance call did the same thing. The [full payout suite passed on all three](../04-bench/safety-attribution.md). With a request for 40 even the final outcome agreed. The wrong service input was visible only by watching the call.

This makes an earlier design concern concrete. A check that tracks control flow can see two successful responses. A check that tracks resource use can see two closed handles. Every amount in this run was positive. The bug is the missing relationship between the original request and each operation on its behalf.

We also [reran the earlier Writer experiments](../04-bench/safety-attribution.md#did-the-same-pattern-appear-outside-payout). The proof rejected all seven changes inside the core. Four changes to the surrounding JavaScript escaped it and were caught by separate tests. In payout even those independent tests needed a stronger observation.

The question I would now ask of each proposal is where a programmer can substitute a different value, which check notices, and who controls the statement of what must agree. The evidence supports keeping both local proofs and observations outside the code being checked.

# What happened between two approvals?

17 December 2026

Give [payout](../04-bench/exp2-payout/payout.gamma) two early approvals. One
has a bad signature, the other passes. Either order can end with a single
payment in the outbox. But only one order leaves the first approval waiting
for another. Checking the final state cannot tell those histories apart.

The [new trials](../compiler/bin/model/event-transaction.mjs) record the
inputs to the generated decision function, even when a second deferral
leaves no visible trace. Check each committed batch against SQLite,
including cancelled alarms. In the [gallery experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-transaction.test.mjs)
one replay creates a print job and timer and the next retires both.
Removing the retired row still fails. Reversing two ignored scheduler
inputs also fails with identical final state and work.

A separate compiler projection retains text fragments for event rules.
It proves which string the program constructs when it commits. It gives no
converse guarantee that equal strings identify equal inputs. A payment key
rebuilt from the approver now shows that origin when we change the payment
guard to agree with the mistake.

I reran the [source and solver audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-rules-audit.mjs)
on the old set and the expanded one. All 22 original branching handlers
now have checked rules, up from 19. The four on the [radio desk](../04-bench/aircheck/README.md)
add nine exits. Of 65 exits overall, five still have ten unresolved
assignments. These are decision rules conditional on commit. The four
buffered trials give examples of order, with no proof for an arbitrary
inbox or all emitted values.

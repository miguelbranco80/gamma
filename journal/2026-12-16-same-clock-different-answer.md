# A tie at the deadline

16 December 2026

If the alarm and a check-in reach an appointment at the exact same instant, should it matter who gets there first?

The original program says no. It tests `now >= deadline` and gives “no-show” in either order. Changing the comparison to `>` gives “checked-in” in one order and “no-show” in the other. We found this [with the implementation alone](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/orders.test.mjs). A second case used two catalog answers. The early-success edit gave “Ready” or “Blocked” with the same two responses assigned to the same two requests.

Both runs start from scratch with [an ordinary runner](../compiler/bin/model/scripted-run.mjs). The synthetic adapter holds the real claims and chooses which answer to supply first. We check that the preceding states, commands, inputs and clock agree. The report records a cancelled timer or retired request even if a new one has the same name.

Differences need interpretation. In payout, one ordering gives “Rejected”, another gives “Pending” with a cancellation outstanding. Those are different snapshots. The second can still reach “Rejected”. In the [two-lane race](../04-bench/automatic/lanes/race.gamma) first answer wins by design. The report shows both results and marks which ones are finished.

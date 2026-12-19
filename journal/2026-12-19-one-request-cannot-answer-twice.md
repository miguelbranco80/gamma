# One request cannot answer twice

19 December 2026

The new solver found a sequence ending in a fifth payment. It used one budget request twice, first as a pass and then as a failure. The actual runner had no second live request. Counting this as a witness would have hidden a missing runtime rule.

I added a [shared projection of pending work](../compiler/bin/core/world.mjs). An ordinary reply requires a live request for its operation. A stay retires the input and adds newly issued work. An entry first cancels old work, including a return to the same tag. A failed attempt publishes neither change. The projection can overcount after an explicit cancellation or an ignored reply, so it withholds exact pending claims there. The [two-request control](../04-bench/automatic/core-runtime.test.mjs) also checks one-shot timer retirement.

In a local run the core proved all five program invariants and seven public invariants in [Payout](../04-bench/automatic/core-payout.test.mjs). It obtained each of the five requested examples through the actual runner, including a restart with an outstanding write. Reopening and reading the database supplied the concrete commands. Removing one from the observed sequence invalidated the fifth-issue check with no change to the saved state.

Resetting the retry counter to one admitted a sixth command. Suppressing retries proved the limit and excluded the fifth. The program's four progress clauses remain for temporal verification. No part of this experiment reads the bank's ledger.

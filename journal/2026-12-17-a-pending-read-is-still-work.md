# Can we still discard while the meter runs?

17 December 2026

The [caller inventory](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/caller-actions.mjs) was built to reason about stopping before a write. It skipped a service with only reads. In the [paint shop](../04-bench/tint/tint.gamma), dropping the discard handler while the meter is measuring leaves an unwanted request ready to run. The caller can also lose its event ID by sending an ignored input.

The table now distinguishes a read from a write. On the first run SQLite reached twelve of the fourteen simple state and input combinations. The other two required `SignOff`. The separate release rule had already reached that state with a calibrated reading and both codes matching. Reusing its prefix as a proposal lets us test a scan and a discard there. Both new trials revalidate inputs, replay the full prefix and inspect the stored state, timers and work.

The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/caller-reads.test.mjs) show that the original program cancels the pending read. Changing to `ignore Discard` keeps it pending. Replaying the same discard ID reports a duplicate. Changing the SQLite read flag instead causes a disagreement. These are separate tests of the program and the store.

The [audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/caller-actions-audit.mjs) found twenty tables in 49 files and rechecked 292 edges. Only the stop rule requires every live state's response to that particular event. A conditional release has its own proof.

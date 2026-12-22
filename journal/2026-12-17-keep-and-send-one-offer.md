# Did we send the offer we kept?

17 December 2026

On the [print desk](../04-bench/auto-holdout/dispatch/dispatch.gamma), choosing a winner writes a seven-field record to state and sends a second copy to the shop. The event table could describe the conditions while leaving fourteen fields unresolved. A per-field comparison with either bid would still permit a mixture.

The [selection check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/event-options.mjs) tries the two candidates as whole values. The single alternative that justifies the answer must be present and match every field in both outputs. The final query repeats the check on all routes. SQLite independently checks the active offer and both values. Removing a field, swapping one output or adding a cent to the price defeats the claim. Equal offers remain possible, so the claim cannot say which was chosen purely from equality.

The [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-options.test.mjs) exercises twelve cases, including ties, missing tickets, late offers, a different job and two undelivered requests retired at the alarm. Forty focused tests passed. All 19 previously proved event handlers remain covered. Counting unresolved outputs separately exposed six values across three exits. They include the cutoff on the chosen quote, a stock decision and two calculated radio fields repeated in the outgoing cue. A proved case split alone cannot settle the contents of a request.

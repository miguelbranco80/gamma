# Which batch was actually sent?

19 December 2026

Two branches of a [loading manifest](../04-bench/automatic/witness-replay/scan-claims.test.mjs) send different batch numbers. The input solver could find a legitimate reply for a different branch. SQLite quite correctly refused it. The confusing result was that an example we could run by hand remained unconfirmed.

When the proposed final answer fails a guard, the [additional query](../compiler/bin/model/witness-issued-inputs.mjs) can now use just the relevant sends on that history, stopping at the last entry. The ordinary searches go first. Only a committed run with the actual claim can qualify. The source induction still uses the same predicates.

In the experiment, an empty manifest sent batch 2000071. Gamma reconstructed histories with zero, three, twelve and thirty scans, checking each sequence number and the millisecond at which it arrived. Even three scans could be missed when branches exhausted the ordinary path limit. The repeated-event search now includes shorter lengths that were skipped.

A preloaded manifest sent 6071. The original search still succeeded in that case. Requiring the other receipt left the example unconfirmed. There was no widening of the replay limit and no additional annotation in the application.

# Look past the first repeat

16 December 2026

Six groups in the [lost reply study](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-survives-an-intervening-decision) had no concrete examples. Reading the saved rows showed why. We stopped when the first repeated command reached the adapter. Some of those commands had themselves timed out, leaving the next request pending.

The [sampler](../compiler/bin/model/recovery-search.mjs) now keeps that stop, restores a separate copy of the same cold checkpoint and tries one more pump. Comparing the two 22-program runs retained every original outcome. Thirty extra histories across six programs supplied the missing examples. All 39 groups now have an execution. The source comparison remains conditional on both requests being queued.

In the [drain test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/after-loss.test.mjs) the original worker dies after issuing a cancellation. On restart the handler repeats the same job. Only if this second attempt times out does the altered program send a different job. The recipient has two distinct records. Checking the first retry alone did not expose the fault.

The added step is still bounded. A fourth attempt, another interruption or a particular reply value could be the first time something goes wrong. The independent double interruption study also ran again and checked 1,133 request pairs.

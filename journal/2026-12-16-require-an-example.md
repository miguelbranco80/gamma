# What did CI require?

16 December 2026

Consider [the payment retry after a crash](../04-bench/exp2-payout/payout.policy). The public contract already asks whether this can happen. It seemed wasteful to ask the owner to write a second script just to insist that the model path had some executable counterpart.

`--require Example_retry_after_crash` reuses that question. It checks for a reached model witness and a committed execution satisfying the original formula. When the model chooses an impossible route to a shared public result, a different execution can still establish the result. The [test office](../04-bench/automatic/witness-replay/required.test.mjs) can finish after a reply. It never refuses at startup, even though the model permits that answer.

We disabled the sampler in one run and blocked the initial request in another. Both lost the required example. The bounded status remains visible in the report. Renaming the witness failed before the search. We then injected a contradictory exclusion into the worker’s input. The committed history remained visible and even the ordinary check failed.

All sixteen named questions across the five policy runs admitted a committed example locally. That is useful evidence about which routes CI really exercises. One retry example leaves the universal retry limit and the honesty of the external recipient as separate questions.

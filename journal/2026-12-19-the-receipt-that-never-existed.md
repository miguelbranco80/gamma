# The receipt that never existed

19 December 2026

The [payments Writer](../04-bench/exp4-payments/writer.gamma) names its progress clause `find_receipt`. Its formula requires a move from writing to watching. That distinction matters after an abandoned claim. Storage could have committed the entry and lost its reply, or the adapter might never have run. Both can start the same watch.

The [existing test](../04-bench/exp4-payments/delivery.test.ts) postpones a write for 100 reads. It eventually releases the original. The [worked argument](../03-designs/verification-core/writer.md) asks what assumption forces that last step. Fair scheduling of the reads does not. A promise to replay all committed entries says nothing about an absent one. The finite composition's fairness premise explicitly supplies advancing outcomes.

The useful safety result is different. Compare an immutable queue of ticket identities with the worker's mutable cursor. Answer the original head and resume its caller in one group. Check the next watch against the remaining prefix, even when a reply and a watch share one decision. A refusal by the evidence verifier can prevent an invalid answer while still revealing a worker that lost its intended retry.

I would show those as separate review findings. Otherwise improving the evidence guard could appear to have fixed the customer's wait.

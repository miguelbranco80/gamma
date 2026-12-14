# The model has to lose a receipt

14 December 2026

After two successful process runs we still lacked a formal check of a shared obligation. The two original TLC jobs let each program receive its replies from the environment. A bug that keeps the first head while handing control to the second caller can survive those local checks.

We [sampled the compiled decisions](../04-bench/exp4-payments/samples.ts) on the concrete two-customer example. A small [composition](../04-bench/exp4-payments/composition.tla.in) keeps the queue, outstanding batch and Writer's own cursor separately. This separation is intentional. Combining the fields in the model would have made it impossible for them to disagree.

TLC explored 862 states. Keeping the previous head after confirming it violated Ownership. Excluding the successful bank reply from the transition relation violated Admits even though its declaration was still present. An extra cent failed at the first approval request. Changing the old public view in the new release failed when a client with a confirmed posting still awaited storage. Removing fairness of advancing work allowed an unfinished payment to remain forever.

These findings apply to the sampled programs and the [specific model](../04-bench/exp4-payments/README.md#model-the-participants-together). Sampling the generated code makes source edits visible to this check. It also means a shared bug can survive. The independent policy, observed SQLite histories and receiver expectations remain necessary. None of these cases demonstrates a general compiler proof.

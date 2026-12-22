# What did the recovered Writer accept?

16 December 2026

A single source can tell us that [Writer](../04-bench/exp4-payments/writer.gamma) needs two fields to match before finishing a batch. It cannot run that transition without a caller. With the original caller alongside, [recovery](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/answer-recovery.mjs) now supplies a real stalled or resumed participant and an answer from the simulated storage service.

We stripped the contracts from both. The source still required the operation nested under the payment and the posting on the queued entry. A restart test linked both to the receipt that took the worker to Complete. The first attempt on the caller is unrelated to the first attempt on the worker.

The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/answer-recovery.test.mjs) changed an attempt generation, a build stamp and only the answer read by the handler. Each invalidated the recovery evidence. A stronger control changed the adapter record too, so both copies reported the same wrong posting. Now the report contradicted the derived rule. A consistent trace can still describe an impossible transition.

The [corpus run](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-fields-still-agree-on-a-cold-restart) covered 37 of 41 candidate transitions with examples. It does not establish that the recipient persisted the record or that every service needs to echo those fields.

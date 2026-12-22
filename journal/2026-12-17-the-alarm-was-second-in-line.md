# What did the alarm see when the queue opened?

17 December 2026

An alarm can run in a different state from the one that armed it. Knowing the handler is insufficient to reconstruct its input. In [SafetyCheck](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-deferred.test.mjs), Mark arrives first with serial 317. Check fires at 10 ms. Both wait. Release at 11 ms enters Open with zero. The saved Mark updates it to 317 before Check runs. The machine commits Warning. Releasing Check on its own gives Clear.

[Review](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#when-did-the-queued-alarm-run) now searches back through entries that deferred the firing. The solver suggests a schedule. A fresh timer pump must supply the actual event and generation. We check the original due time, the replay clock, the state each decision saw and the final transaction. Two firings with the same name can have different IDs. A terminal first decision can leave the second queued.

I ran `compiler/bin/gamma review` on that fixture. Three additional SQLite histories contributed 16 decisions to graph comparison and reached Warning, which ordinary samples missed. All 182 targeted tests passed. The stock test now accounts separately for the one new initial decision and the ten event decisions. I reran 34 focused tests after adding the transaction order to the report.

These histories establish possibilities. They leave longer queues, eventual release and the promptness of an external clock open. No source annotation was required.

# Which answer was expected?

17 December 2026

Reverse the last condition in [Publish](../04-bench/exp5-publish/publish.gamma), with its owner rules removed. An independent SQLite control sent a coherent conflict, then reopened the store. The public answer said `Published`. Yet the short recovery report said both callers kept the “expected answers”.

[The batch experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/batch-recovery.mjs) ran the edited program without interruption, then checked the tickets after killing workers. The six kills test a real property, agreement with that same execution. Both callers can keep the wrong answer. The short and long reports now name the uninterrupted program as the point of comparison.

Also try reviewing the stripped publisher with just its protocol. Recovery cannot run without its partner. The short report previously said `UNVERIFIED`, then gave observations from unrelated checks. The longer report advised passing `--peer`, which only `recover` accepted. Now `review --recover` also accepts it and the short report gives the reason when recovery cannot start. A two-version review uses the selected partner for the candidate only.

[Regression tests](../04-bench/automatic/recovery.test.mjs) check the missing, mismatched and explicitly selected partner. Missing request observations and altered request evidence [remain separate reasons](../04-bench/automatic/recovery-bodies.test.mjs) to withhold a result. No protocol or business rule changed.

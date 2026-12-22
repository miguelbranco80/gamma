# Two positive changes in one history

18 December 2026

Establishing that a change can be positive in a projected state still leaves the question of which amounts the generated executions actually exercised. We [limited a desk](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-balance-review.test.mjs) to accepting a zero count or a number whose double is 38. The sampler recorded hundreds of matching events. Every accepted amount in those samples was zero. Handing the legal amount 19 to the same program in SQLite took 24 down to 5 and back up to 24.

The [audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/reply-balance-audit.mjs) now separates attempts to exercise a change from positive observations and keeps an example only where a single history supports its entire calculation. A second control permits credits and debits on different launches. Both have positive observations but no history can demonstrate the two together.

We also found a genuine [rendering failure](https://github.com/miguelbranco80/gamma/actions/runs/50311335851). When a partial report omitted both program references, the two absent digests passed an equality test. The next access crashed. We now require a real digest before considering the balance. The five issue-origin tests and four affected brief cases passed locally with the repair.

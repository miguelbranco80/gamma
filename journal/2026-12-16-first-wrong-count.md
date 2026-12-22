# The first wrong count

16 December 2026

A caller can receive exactly the same answer while the service has already used one more retry than the model says. The next request can also agree. We were testing only the consequences of that internal disagreement. On the parallel payout, changing the retry increment to two passed the old comparison across 8,544 decisions.

The [new check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/saved-counters.mjs) looks at the saved number immediately, including during a transaction that replays deferred inputs. A retry which should leave two attempts now fails at the point it saves three. We keep all counters on one consistent model path. A separate test makes two possible starts with different pairs of numbers. Choosing an agreeable number from each start would accept a pair the model never produced.

Some of the model's counters deliberately stop distinguishing larger values. The check interprets the last bucket as a lower bound. An unknown value weakens the comparison further and appears separately in the report.

The [six controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/saved-counters.test.mjs) passed. Among our 22 stripped programs only one contributed these comparisons, with 220 exact observations. The separate source proof remains useful when there is no modeled counter or a threshold lies beyond the final bucket.

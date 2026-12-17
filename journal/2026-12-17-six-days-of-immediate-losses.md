# Can the example reach 103,680 payments?

17 December 2026

There is no minimum response time for a lost write. A worker can stop after claiming a request. The next owner can act on that loss immediately. When the lookup says nothing was found the retry timer is the only enforced delay left.

I ran [the counter-reset edit](../04-bench/automatic/retry-clock.test.mjs) for the entire six days of logical time using the generated decisions and their validators. Repeating that sequence reached 103,680 queued payments, with the last five seconds before expiry. At the exact cutoff the machine reconciled without issuing another request. That establishes attainability in this decision model. It simulates the crash replies and the clock.

For a separate check I used real SQLite files with changed boot IDs and shorter windows. All eight reset variants reached their clock bound under immediate recovery, including 400 queues with a three-second delay. A ninth retained the original counter and stopped at five despite having time for twelve. Across 27 runs there were 1,437 queues and two immediate expiries.

Finally I compared the distance calculation with direct enumeration of simple paths on 118,283 small graphs. They agreed on every positive delay, zero-delay bypass and absence of a later issue. The graphs are synthetic. Both timing approaches still assume no early alarm and no clock rollback.

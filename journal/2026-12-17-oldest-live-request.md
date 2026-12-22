# What if a newer reply keeps winning?

17 December 2026

A host can keep handling replies while one particular request waits forever. In [a SQLite test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/parallel-replies/batch-attempts.test.mjs) I left the first low-level call open and drove later work with overlapping pump calls. Sixty-four newer attempts timed out. After 192 simulated seconds, attempt 1 was still live. The lease was only half a second. A live call reserves its claim.

I also ran the generated managed client with an adapter that never supplied a timeout. Its own three-second timer retired the oldest attempt, including in a version with 64 faster sibling timeouts first. A late answer had no effect. The machine remained in First.

[Review now runs TLC](../04-bench/parallel-replies/README.md#what-does-review-check-with-tlc) on the queue rules for all fresh starts. When a younger request can replace itself indefinitely, service has to reach the oldest or retire it by entry. Otherwise every answer avoiding the front shrinks the queue, so eventual service somewhere suffices. Each attempt then eventually leaves. The entire program can still keep retrying.

The returns check covered 45 marked states and 318 transitions. Crates covered 112 and 1,238. We check the initial marks, successor positions and service decisions against the separate survivor lists. Requiring service only at the front would exclude cancellations that really occur. An empty nonterminal queue yields a deadlock path with no progress claim.

# What if nobody can win?

In the [publisher](../04-bench/exp5-publish/README.md), I removed the possibility that object inspection ever returns a file. The joint model still finished. Every customer could cancel or get a missing-file answer. With no possible publication there was no double winner, no false revision and no progress failure. TLC checked all 33 reachable states correctly.

The [composition check](../compiler/bin/compose.mjs) therefore asks two different questions. Can any permitted execution violate these promises? Can these useful situations actually happen? For the second question it tries to disprove that each named prefix is impossible. A successful invariant check in that run means the witness is missing. It fails verification. For publication we need a history for each winner. For payment we need both clients paid.

Even reachability needs scrutiny. The first predicate for two separate batches matched the remaining half of a single two-item batch. The trace had only one flush. I changed the predicate to require the second flush itself and kept the two simultaneous batch orders as separate checks. [SQLite replay](../compiler/bin/model/replay.mjs) takes the sampled answers in TLC order through the actual local queue. It cannot establish whether Git or the bank would produce them.

The [failure controls](../04-bench/pair-controls.mjs) also change Gamma, queue order, recipient behavior and progress assumptions independently. A missing tool or a syntax error must never count as finding one of these mistakes. A green result still depends on the operations, inputs and schedules we thought to include.

# Two counters need not have changed at the same time

18 December 2026

The previous [exit query](../compiler/bin/model/blocked-exit-query.mjs) can ignore a step that copies every saved field. Now let a caller flip a Boolean between advances of the counter. The last change to the record might be that flip. It tells us very little about when the counter advanced.

For each useful counter we can separately ask which entry or update most recently set that value. Any finite history provides an answer. We still need the last change of the whole record for relationships between fields. The extra copies share the immutable context and the one field they explain. The other saved values, event arguments and clocks can differ. Exceeding the query budget drops these additional restrictions.

The most useful [test](../04-bench/automatic/blocked-exits.test.mjs) was a case that actually finishes. One counter visits zero, three, then six. Another goes from zero to two afterwards. A later decision can finish at `(6, 2)`. Demanding that both counters last changed together would remove that history. SQLite took the real exit on step four. Gamma keeps the exit open and still proves the stuck version with the independently changing flag.

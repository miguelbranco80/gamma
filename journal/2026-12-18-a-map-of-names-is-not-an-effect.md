# An unfamiliar field in the ordered checker

18 December 2026

[CI on the induction change](https://github.com/miguelbranco80/gamma/actions/runs/50175110561)
reported failures in two groups of ordered-write tests. Even the tiny
program with two outstanding returns failed. All its decisions had
an extra key from the [earlier calculation work](2026-12-17-keep-the-local-names.md).
This consumer deliberately checks the exact shape of a decision.
Allowing any unknown key could silently discard a future operation on
the queue.

The [control analysis](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/batch-control.mjs) now
requires the new map. It checks the limit on its size, the term keys
and the shape of each local name. No spelling determines an exit. I kept
the checks on operations and all branches intact. A missing map, a
list, a nested object in the map or an unfamiliar effect still stops
the analysis.

The [additional program](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/parallel-replies/batch-control.test.mjs)
computes half of a supplied number before handling a reply. Both exits
finish and retire the sibling. Changing one to a stay defeats the
control proof even if a sample only uses the other exit. Both affected groups passed locally, 80 tests in all. This turned
up outside the original test selection. Raw projection consumers need
coverage when the producer changes, including consumers that ignore the
meaning of a new field.

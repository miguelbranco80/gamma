# Only the kits changed

18 December 2026

Removing the kit check from a [workshop](../04-bench/exp14-split/README.md)
leaves a true statement about the best possible use of the tables.
Previously the user had to notice a missing line in the explanation.
We can make a stronger statement directly. Change just the number of
kits to any other allowed number. The completed plan cannot change.

The [solver](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/input-effect-proof.mjs) sees two
copies of a handler. Hold every other field and the decision time fixed.
One copy must finish. Could the other stay open, select a different
terminal state or store anything different? A second branch writing
the same answer still counts as agreement. An unsupported or unsafe
calculation stops this check.

There are two ways this could fool us. A field could be fixed at a
single value. A saved combination could be legal in isolation and
impossible to reach. The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/input-effect.test.mjs)
include both. Even when the universal comparison succeeds, publication
also requires two real commits with the requested variation.

Across 25 programs the [independent audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/input-effect-audit.mjs)
checked 658 solver answers and submitted 608 histories through fresh
SQLite stores. Of 304 pairs, 269 showed a change and 35 had a proof
of independence. Two edits changed which fields mattered. One dropped
kits. The other used the outgoing end of a track where the producer
expected the incoming end. The check needed neither rule to expose
the change.

# SpacerTicket

A [workshop](app.gamma) allocates 120 mm per spacer, 3 mm per cut and a 50 mm remainder. Revising even to the same quantity revokes the inspector's signature. An uncertain handoff requires reconciliation. The [rules](app.spec.gamma) assume correct measurements and inspection data and concern one ticket per instance. They say nothing about how many sheets the printer produces.

After [setup](../README.md#setup), run from the repository root

```sh
app=04-bench/exp19-rebuild/independent/workshop
compiler/bin/gamma check "$app/app.gamma"
compiler/bin/gamma test "$app/app.test.gamma"
compiler/bin/gamma ci "$app/app.gamma" --require peak/Printer.ticket/1
```

The author reported that the first draft passed. The rerun met 16 requirements from the program and one pinned request ceiling. The 19-state model checked progress. The [nine tests](app.test.gamma) made 37 assertions across 10 orders. The author needed JSON to distinguish the open progress question from the finite model result.

| Change to the implementation | What happened |
| --- | --- |
| Refuse a bar that fits exactly | The exact-fit proof stayed open. SQLite reported zero pieces on a 1,280 mm bar. |
| Carry the signature across an edit | The ticket rule was refuted. A signature for two pieces carried over to three. |
| Treat an interrupted handoff as success | Both the positive-reply rule and the uncertainty rule were refuted. |
| Always issue a feasible ticket for one spacer | The proofs passed. The pending request showed one spacer and 1,157 mm left where the test required ten and 50 mm. |

The last edit passes the material equation. The signed draft is outside the scope of a send rule. The [ferry](../ferry/README.md) has the same problem with two lane weights.

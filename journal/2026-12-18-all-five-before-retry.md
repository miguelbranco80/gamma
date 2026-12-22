# All five before the retry

18 December 2026

The [two receivers](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-witnesses.test.mjs) turned up a regression in CI. The test read the number of paths consumed by the second example search. The report had no such field. In the same run, all five exits had separate histories in SQLite.

Trying [one writer for each independent field](../compiler/bin/model/source-writers.mjs) let the ordinary search supply both readings. This run explored twenty paths, took five assignments and committed five histories. We now record both sets of counts. A first-pass example also tries to distinguish the two readings when the decision permits it. Equality must remain possible when only a tie reaches a particular exit.

The other program clears the opposite reading on every capture. Both joint decisions are still satisfiable if we hand the solver a state with two readings. In the actual program no input sequence can produce that state. The regression now requires the second search to do work here and checks that the report still has only three examples. Spending its budget cannot convert the missing two into a proof of impossibility.

The altered history control now picks the joint result by branch number. Its position in a list of examples depends on search order.

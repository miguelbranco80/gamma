# Which state did we start in?

16 December 2026

When the first decision has two branches, exporting just the first one can prove that a losing outcome is impossible. We had stopped the exporter in that case. We now let [TLA+ start](../compiler/src/codegen_tla.rs) in either committed snapshot. This preserves what a property sees at the first instant, including requests already queued. It introduces no artificial startup transition.

In one [control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/initial.test.mjs) both starts say `Open`. They store different Booleans. After `Go` only one reaches `Lost`. Another control lets both starts collapse to the same model snapshot. The two paths disagree on the exact time used for a retry, so the deadline check still has to keep both. An exporter that forgot one could make a false promise about that retry.

We tried a batch of one or three initial reads followed by two more. The [Lean check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/bounds/bounds.test.mjs) requires enough budget for every start and one real path in the graph attaining five. A modified certificate that budgets only for the smaller start fails. An extra startup path can also change a finite answer into an unbounded one.

This closes an unnecessary restriction on programs people already write. A branch selected by an arithmetic condition can still enter the model for lack of a more precise projection. Reachability there and replay with actual inputs remain separate results.

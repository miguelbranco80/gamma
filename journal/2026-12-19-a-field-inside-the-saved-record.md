# A field inside the saved record

19 December 2026

The [fourth wait](2026-12-19-sixth-command-after-migration.md) exposed an awkward split. A long replay showed six commands. When asked whether the upgrade kept the saved values, Gamma answered that the module had imports.

The decision evaluator could already calculate nested values. I connected it to the [frame comparison](../compiler/src/refine/scalar/migration.rs) with a stricter requirement on the output. The checker walks the declared layout and needs an expression for every field, plus the safety of all evaluated work. Only the earlier type constraints are premises. The new reader must accept each input. The result must also be valid and equal.

On Payout, Z3 found a saved `RetryWait` with four attempts. Both old-schema readers accepted the reconstructed record, including the sealed approval. The generated migration returned one attempt. This is enough to refute preservation on every typed snapshot. It says nothing about whether the named approval was ever granted. The earlier SQLite execution answers the reachability question independently.

In a [sensor experiment](../scripts/refine-migration.test.mjs), adding one and subtracting one from a bounded imported reading preserved every field. Removing the upper bound reproduced overflow at the largest safe integer. Swapping two readings and dividing by a difference that vanishes only at 1617 both produced replayable examples. The solver and replay still rely on the compiler's translation and the generated readers.

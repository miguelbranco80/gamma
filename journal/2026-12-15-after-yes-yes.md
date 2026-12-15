# After yes, yes

The two [Pi orders](../04-bench/exp7-pi/proposal.outcomes.json) still have unequal items. Removing the second item only for equal strings passes every example and the old outcome check. With the new `concat` relation the [verifier](../compiler/bin/model/outcome-concat.mjs) refuses both message sites. On another edit it identifies just a bad lookup behind a branch on a rare ID. Splitting a constant and moving part of the computation into a helper succeeds.

Two precautions mattered. One event name can denote several occurrences. The verifier checks every control path for a second introduction of the source payload. It declines a machine that might review twice. Also, a recipe cannot authorize a write by itself. The [runtime](../runtime/src/outcome.ts) still insists on a separately supplied approval. An audit reports disagreement even when the approval, row and caller's answer all agree with one another.

The [independent comparison](../04-bench/outcome-controls.test.mjs) evaluates 9,360 expressions using fresh characters for two inputs. No literal in the experiment contains either character. Equality of the resulting words agreed in both directions with the symbolic check.

These checks say what a sent body contains for the specified inputs. They leave room for refusal of a correct conditional expression. They cannot guarantee a lookup ever occurs. The existing recovery witness and liveness claims still have work to do.

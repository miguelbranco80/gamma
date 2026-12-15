# A proof at each send

The earlier experiment supplied both sides of an equation by hand. I now use `--require LeanConcat_approved` on [Pi](../04-bench/exp7-pi/README.md#when-equal-items-disappear). Each send has its own theorem. The left-hand side comes from the expression recorded after tracking arguments and state. The right comes from the independent owner rule. Their original groupings survive. Variable positions represent different fields, even if their example strings happen to agree.

The [proof](../compiler/bin/model/Concat.lean.in) interprets every variable as an arbitrary sequence of numbers. A character literal contributes its UTF-16 code units. Evaluating concatenation appends sequences. The argument that flattening preserves evaluation uses induction. Lean 4.22.0 reports no axioms for this lemma or either site. Replacing the second variable with the first on one side fails the proof.

A true theorem about the wrong expression would be little help. The [CI reader](../scripts/verify-concat.mjs) reconstructs the two statements from the archived expressions, the two known input identities and its own expected message. It checks the exact proof text and the list of goals in the log. Missing evidence fails.

The compiler and the extraction of a variable from a particular reply remain trusted. No claim about reply delivery, uniqueness or eventual success is implicit in the algebra.

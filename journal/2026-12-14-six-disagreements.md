# Four out of 48, twice

Lean checks statements about a translation. A developer will run the generated TypeScript and the store. I wanted a case where the proof and executable could both look healthy while disagreeing.

[The test](../04-bench/request-proofs/verify.mjs) compiles each of the eleven command projections and three deliberately altered rules. I gave both paths the same records. For each call I ask Lean to establish the truth or falsity of `permits` according to the actual executable's answer. The concrete cases include non-ASCII request identifiers, a large integer, a token under two amounts and edits differing in a single field. The 169 comparisons on original rules and 114 on changed rules agreed.

I then deliberately mixed versions. The original publisher accepts an edit exactly when its base matches the observation. The changed one compares the base to itself. Both rules still require the right queued edit and a Boolean decision. In both versions four out of 48 commands passed. On three stale combinations the original accepts a decision to report conflict. The changed program accepts a decision to publish instead. Six of the propositions failed.

The [CI check](../scripts/request-evidence.mjs) retains the mismatched run as a negative control. It requires the precise failures, including their positions. This exercises translation agreement on these inputs. It leaves dispatch, authenticity and the proof of the translator separate.

# The order no one supplied

A reviewer can understand `"after:TWO"` versus `"after:TWO,TWO"` more easily than a report that a join has no known origin. Can we show the two strings without claiming to have seen an order that nobody submitted?

After a [string check](../compiler/bin/model/outcome-concat.mjs) fails, the [diagnostic](../compiler/bin/model/outcome-probe.mjs) can try equal inputs and a small selection of other strings. It starts from the first order and changes one field. It calculates the corresponding hypothetical approval from the independent recipe. The approved orders used in the original check stay intact. The normal validators, compiler output and SQLite runner still have to admit the new case.

A difference in the sampled client does not suffice. The recipient may make a proposed path impossible. The probe asks TLC to reach the wrong write or lookup and checks the steps again. One test changes only the lookup on equal inputs. Repeating verification with the synthetic order as an explicit input produced the same `AuthorizedLookup` trace.

The unvisited branch guarded by a rare identifier is a useful limit. No generated pair exposed it. The original static refusal still blocked verification.

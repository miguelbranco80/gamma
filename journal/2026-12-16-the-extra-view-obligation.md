# The additional view check

16 December 2026

The full suite caught a regression I introduced by making public result validation visible. Once every field was checked, the comparison of two equivalent integer ranges stopped passing. The new failure concerned a reading of zero. No such reading could enter the store through these programs.

The [fresh comparison](../compiler/bin/refine.mjs) now uses the successful validation of the state in its separate view obligation. The test requires three certificates, covering the helper, the decision and the public read. Each has a nonempty domain and rules out the relevant failure. The check for an arbitrary snapshot still takes only primitive input facts.

The [new control](../04-bench/automatic/refine-bounds.test.mjs) widens only the saved field to `Nat`, while the public result still promises one through eight. Both versions can now commit zero. Reading it fails with a different error in each version, so the tool refuses equivalence. A manually constructed invalid state can expose those messages even on the safe versions. This is why the fresh comparison has to say which inputs and readers it covers.

# A failed decision still has a prefix

For `9 / (s - s)` there is no successful commit. Proving every saved result valid would say nothing about the division. I added a [control](../04-bench/automatic/core-proof.test.mjs) that compares the inventory and the actual question in both verification profiles. The version with `9 / s` passes at `s = 1`. Both profiles leave the other version unresolved before any replay.

The [graph](../compiler/bin/core/graph.mjs) records the attempted expression separately from the commit. Source induction can forget restrictions that are specific to a running service. Runtime induction can track pending replies. Both now use one [rule for all incoming paths](../compiler/bin/core/preservation.mjs) and the same [trigger and failure questions](../compiler/bin/core/questions.mjs). A view or migration over an arbitrary snapshot gets no fresh-state assumption.

The first development run caught three tests that edited a checked plan in memory. The shared graph rejected those edits earlier. I kept the original controls by injecting the defect before sealing and added the post-seal rejection as a separate assertion. All 117 targeted tests passed on the repeat. The 124 checks covering evaluation and related proof consumers then passed. These runs are development evidence.

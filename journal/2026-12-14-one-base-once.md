# What makes a base revision single-use?

The [worker](../04-bench/exp5-publish/indexer.gamma) decides whether a queued edit should win. Could we say something about more than two sample files? I exported the conjunction of the request checks to Lean. [The generated definition](../compiler/src/codegen_lean/enforce.rs) receives an arbitrary edit, queued head, observed revision, proposed Boolean and batch ID. Lean proves that the allowed edit is exactly the queued one and the decision must match the observed base.

That leaves a gap between observing and committing. [The history model](../04-bench/request-proofs/History.lean.in) collects the successful edits for one channel in commit order. Under a comparison with the current revision at commit and freshness of each new revision, the list of current and previously used revisions has no duplicates. [Induction](../04-bench/request-proofs/Publisher.lean.in) covers any finite length. Two separately checked histories reuse a base when I remove either condition. The axiom reports list only propositional extensionality.

The [other request proofs](../04-bench/request-proofs/claims.mjs) also exposed a limitation in the original approval example. The amount always equals the local request. The token names only the request ID, approver and epoch. The very same token satisfies the rule in a 100-unit context and a 200-unit context with the same ID. A separate order must establish what that ID denotes.

I would use Lean to expose exactly which hypotheses the argument needs. The proof says nothing about which commands run, whether a record is trusted, or whether a real Git update preserves the history. The execution and two-process controls still matter.

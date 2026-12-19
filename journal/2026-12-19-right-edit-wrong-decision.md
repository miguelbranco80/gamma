# Right edit, wrong decision

19 December 2026

The first finite table for the [Git publisher](../04-bench/exp5-publish/indexer.gamma) contained a transition that answered the wrong edit. The executable input check `located_edit` would have rejected that receipt before it reached the handler. I was asking the solver about a larger set of receipts than the implementation sees.

The [store](../runtime/src/sqlite-store.ts) retires a particular request, loads its original payload and evaluates the exchange before stepping. The [core](../compiler/bin/core/delivery.mjs) now carries the original subject when there is a single live remote request. If it loses track of which sibling survived, it permits an arbitrary subject. The [echo test](../04-bench/automatic/core-delivery.test.mjs) delivers two same-operation replies in both orders. Retiring one sibling cannot establish which number the other will return.

This proves three useful relationships on the linked publisher. The task submits the original edit. The worker answers that edit. The answer matches the original caller. The separate rule `decision_matches` still fails for a synthetic response. The repository can name the right edit and offer inconsistent information about acceptance, the previous revision and the new revision. The real queue rejected that decision and reopened with unresolved work.

That is an executable veto of a candidate. It tells us what an inconsistent service answer can do. It does not establish that the independent Git implementation produces that answer.

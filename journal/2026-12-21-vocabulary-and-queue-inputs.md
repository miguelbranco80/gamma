# What can a worker rename?

The [inventory](../04-bench/exp18-prototype/inventory.md) still has 686 modules. Of 679 original paths, 604 have the same content, 74 changed and one disappeared. Eight arrived. In particular, 386 are reachable only from review under the command walk. A smaller set of rules has yet to translate into a smaller tree.

Searching for benchmark vocabulary turned up no remaining verdict keyed by the selected names. But a negative search is easy to satisfy. I tried [changing the vocabulary](../04-bench/exp18-prototype/names.mjs) of real programs and damaging each program again. The first Writer run failed even on the healthy version. I had changed `head` and `tail`. The [local runner](../runtime/src/local.ts) literally constructs those keys when starting the worker. Accepting that rewrite would claim a proof for a worker that could not consume its actual assignment.

I kept that incompatibility as a separate rejection test. With the assignment shape intact, a different worker, operation, subject, receipt and caller predicate retain the good verdict. Omitting the revision comparison refutes that renamed predicate. The search, stock and retry controls also distinguish the original decision from the edit. Four controls test independence from the old vocabulary. They cannot establish generality on their own.

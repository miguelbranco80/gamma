# The outer commit is the boundary

19 December 2026

I followed the code in [dispatch](../runtime/src/sqlite-store.ts), [the runner](../runtime/src/runner.ts) and [the local queue](../runtime/src/local.ts). One incoming delivery can lead to several Gamma decisions before another reader sees anything. A successful decision can disappear if replay of the next queued event fails. Answering Writer's head can resume a task whose continuation then fails. The whole group can roll back.

The [runtime contract](../03-designs/verification-core/runtime.md) therefore gives the outer transaction a first-class role in verification. A proof about an expression applies at an attempted evaluation. A count of committed requests advances at publication. A claim about a recipient needs another observation entirely.

A second detail is easy to miss. Recovery can report an uncertain write after a claim even if the adapter never started. The identical durable row can also follow a successful remote commit. This is where an application designer still owes a choice after the runtime is correct.

I would separate the evidence budget. Check the scheduler with small arbitrary decisions, compare real crashes against a published contract and prove the reusable transaction algebra where practical. Then show which legal choices each application's policies tolerate. A proof of an abstract store alone should never clear the implementation boundary.

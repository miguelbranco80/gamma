# Guards have an order

16 December 2026

The test invoice requires both quantity and quote to exceed 410. It divides by their difference. The first solver assignment failed the launch rule. Stopping there missed an admitted order for 411 and an admitted quote for 411. SQLite reproduced division by zero on the actual reply.

The [search](../compiler/bin/model/expression-replay.mjs) still records the first refusal. It can try again with necessary conditions from successful startup and the incoming reply. The [companion proof](../compiler/bin/model/guarded-expressions.mjs) uses only what the calculation can already rely on. For startup there is no earlier check of the request being constructed. After startup it can carry the immutable context forward. Each reply gets a separate copy of its actual admission predicate.

The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/guarded-expressions.test.mjs) check the order of evaluation, a sibling reply without protection, and all 1,323 store runs across three invoice variants. Ten admitted calculations failed. They also uncovered a reporting problem. The ordinary model can still fail on a reply that the service is required to refuse. Readers need to know which execution failed.

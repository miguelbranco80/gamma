# The last usable request ID

16 December 2026

We established how many earlier requests a retry overflow needs. Could the runtime ever persist that history?

Starting with a fresh SQLite instance, move just its next unused attempt ID to the largest exactly supported JavaScript integer. Queue one request. The old store committed. Reading the number as text returned 9007199254740992. The next ordinary delivery failed with `ERR_OUT_OF_RANGE`. Moving the revision to the same boundary reproduced the failure independently. SQLite can represent that integer. Our Node reader refuses to return it as an ordinary number.

The [store](../runtime/README.md#what-happens-at-the-last-request-id) now requires the next unused ID and the revision to remain readable. The [test](../runtime/tests/transaction.test.ts) also asks for a pair with one ID remaining. The second allocation fails and the first leaves no trace. Retrying the same event ID with a decision which needs no request succeeds if there is still room for a revision.

The scheduler now has a more precise explanation. Its three retry calculations remain open in the unbounded source model. In a fresh SQLite instance the necessary history exceeds the entire supply of attempt IDs. The store can still stop on exhaustion. We deliberately forced this limit to inspect the semantics. We have no evidence of a workload approaching it in practice.

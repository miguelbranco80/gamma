# Can the same guarantees survive a different application?

We start from `9a8524d`. The [first counterexample](../journal/2026-12-14-wrong-cancellation.md) passes the original full CI run. Run `node --test 04-bench/exp2-payout/tests/correlation.test.ts` from the root after the [normal build](exp2-payout/README.md#how-to-run) to check the recipient's jobs independently.

## Criteria before building the second application

Use [parallel payout checks](exp2-payout/payout.gamma) and [payment plus ledger](exp4-payments/README.md) as controls. [Publish real file bytes](exp5-publish/README.md) from competing edits to a local Git store as a second application. A stale edit must lose, even when an intervening change restores the original bytes. A retry of an earlier winner must return its own result after another revision has been published.

| Question | Positive control | Failure that must be visible |
| --- | --- | --- |
| Which operation? | Distinct requests with similar data, retry the original | A well-typed command or receipt for the other request |
| Who defines success? | Keep the same public promise through an internal refactor | Change one publicly visible answer or omit required work |
| Can the checks be reused? | Two clients sharing a worker, both arrival orders, both applications | Cross a reply, lose work or assume eventual delivery without saying so |

Keep application-specific recipient behavior explicit. Count separately what a compiler rejects, what execution prevents, what a finite exploration finds and what relies on a trusted service. Exercise the actual storage and restart paths alongside the small models. A second handwritten simulator for just this application would leave the third question open.

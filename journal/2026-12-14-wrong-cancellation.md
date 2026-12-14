# A cancelled payout with a job still running

At `9a8524d` I changed just the compliance cancellation inside `on Cancel` in [PayoutFlow](../04-bench/exp2-payout/payout.gamma). It sent `req` in place of `ch.check_id`. I rebuilt the generated files in a disposable checkout. The generated TypeScript changed. The TLA+ model stayed byte-for-byte identical. The full verification command still passed all 65 checks.

Then I simulated a recipient with two jobs, `x:budget` and `x:compliance`. Cancellation removes the requested job if present and reports `Drained` when that key is absent. This is enough to make retries idempotent. After two matching acknowledgements the original program reached `Cancelled` with no work left. The edited one reached the same state with `x:compliance` still running.

The attempt and generation were right. The handle closed exactly once. The wrong string went out *before* any of those checks could help. The [new test](../04-bench/exp2-payout/tests/correlation.test.ts) observes the recipient, checks both delivery orders, retries each cancellation after an ambiguous result and keeps an unrelated job live. The edit now fails on `recipient still running compliance`.

For [the next comparison](../04-bench/generalization.md) I want to distinguish catching this in one regression from giving authors a reusable way to state which job belongs to a request.

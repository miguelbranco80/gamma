# The sixth request that never ran

A request count gives the owner a direct way to ask “does this machine ever issue more than five payouts?” There is no need to expose a private field or hope that a developer remembered to increment it. `sent(Bank.bank_payout) <= 5` applies to a fresh instance, including the initial decision. This is distinct from pending work, delivery by a worker and actual debits. The [small control](../04-bench/counts.test.mjs) replaces a request on every timeout. SQLite has four rows and just one outstanding attempt on the trace that violates a bound of three.

When I put the same check on full Payout with a bound of five, TLC issued **six**. It repeatedly chose TimedOut, NotFound and RetryNow. I reran the [SQLite schedule](../04-bench/exp2-payout/tests/torture-and-parity.test.ts) and counted five requests and five lookups. The sixth attempt was impossible. The model had been free to ignore the condition on `p.attempts` at every turn. This is a failure of precision.

The [observer](../compiler/src/codegen_tla/counts.rs) retains values up to one past the highest threshold and saturates there. The next question is how to preserve the deciding private value independently, so that a reset to one, a tighter limit and a correct increment have different verification results.

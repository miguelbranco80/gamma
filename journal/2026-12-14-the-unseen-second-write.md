# The unseen second write

We had two concrete orders for 4,200 and 17 cents. Add a branch that repeats the payment **after** a successful reply only when the amount is 42 cents. It bypasses a policy that forbids retry after uncertainty. It also preserves the values of every forwarded argument. All four SQLite histories match.

[The new check](../compiler/bin/model/outcome-static.mjs) visits each state before and after the first write. It uses the full list of outgoing requests on each branch of the [compiled control model](../compiler/src/codegen_tla.rs). The walk terminates even on a retry loop. A second send to an append-only recipient blocks the build. An idempotent recipient instead incurs a recorded dependence on its ability to coalesce repeated requests.

The [regression](../04-bench/outcomes.test.mjs) runs the same edited source twice. With the original amounts, the verdict is `unverified`. This graph ignores guards, so a reported path alone cannot establish two committed debits. Include the 42-cent order and the model supplies a counterexample. The bank commits, acknowledges payment and commits again.

The distinction works in the other direction too. Sending one command cannot establish that a provider commits only once. The recipient statement and the provider's own atomicity remain separate evidence.

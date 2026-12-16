# Can we score the other track first?

16 December 2026

The last radio refactor gave the current track's score a name. Read it aloud and it sounds like the same comparison. But a local variable is eager. The original expression scored the new track first. After extraction the current track came first.

We tried a pair of [invoice calculations](../04-bench/automatic/refine-cases.test.mjs) where both helpers could fail. In SQLite one version failed a result check and the other divided by zero. A proof that compares only the successful values would miss this.

The [new check](../compiler/src/refine/normalize/order.rs) asks whether one of the two helpers always returns a valid value. The variables of one call are independent of the other's, including when they have the same name. Otherwise opposite restrictions on two unrelated inputs could appear to rule out simultaneous failures.

For a strict comparison with an adjacent binding and no escaping use, a call that always succeeds can pass another pure call. The compiler still checks the complete transformed copies. The decision proof now accepts all five radio refactors in both directions. It continues to withhold proof on every known fault and deliberate change. We have not established any service property by doing this.

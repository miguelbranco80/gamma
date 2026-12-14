# Which version did we compare?

14 December 2026

A migration can describe yesterday's frame incorrectly and still be well typed. An empty test database tells us nothing about the consequences. The earlier [broken posting upgrade](2026-12-14-another-state.md) motivated a second compiler command that receives the two actual releases.

[`gamma compat`](../compiler/README.md#comparing-releases) checks the earlier frame against what the candidate says it used to store. It then follows each migration arm and asks what could still arrive there. A live timer needs its name. A deferred approval needs a future handler or a place to wait. A dispatched call needs its original input and reply protocol. A public ticket needs its old answer shape.

The [tests](../compiler/src/compat.rs) include individually accepted edits to a timer, a deferred event, a reply payload, an operation, a refinement and a published view. The comparison rejects those edits. It accepts the private field rename in the [new payout](../04-bench/exp4-payments/payout-v2.gamma).

A change from returning one to returning two also passes. That result is deliberate. The comparison establishes structural continuity. Real client expectations, replay and bounded model checking still have separate work to do. A historical build also needs its own dependencies. Loading both versions against one accidentally modified protocol file can conceal a break.

# Can we safely swap the two branches?

17 December 2026

[Three camera edits](../04-bench/wildlife/README.md#first-reading-at-4f729ec) produced matching schedules but no equivalence proof. An inverted direction test had swapped arms. A local Boolean changed position in a conjunction. A request had `frames: 1 + 2` instead of `frames: 3`.

The [comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-rewrites-preserve-a-decision) can exchange the arms while removing a negation even if the underlying condition can fail. Both evaluate it once. Moving a test within the condition needs stronger evidence. A failure on one side of a short circuit can be observable. We only reorder total comparisons and Boolean reads. Evaluating integer constants checks every intermediate and respects truncation toward zero. The compiler rechecks both private copies. All 21 generated camera programs were byte-identical to the old compiler's output.

The first attempt still missed 17 of 32 equivalent compound tests. Taking off the outer negations first let it recognize all 32. It declined all 16 incorrect changes. Four deliberately broken comparators each accepted a wrong change. Independent executions on the scheduler, payout, publisher and Writer agreed on six refactors and six mistakes.

All 89 Rust tests and 120 targeted comparison tests passed together. In a fresh run of the 20 frozen pairs all 14 changed Gamma programs still showed a difference. All five matching Gamma edits now have a proof. The host-only edit gives the same Gamma decisions while ten camera entries are wrong. The proof covers fresh Gamma decisions, views and executable guards. The host needs its own evidence.

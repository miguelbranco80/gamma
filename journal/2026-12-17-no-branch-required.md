# A request can be impossible without an if

17 December 2026

A scale supplies a nonnegative measurement. The operation accepts a signed integer. Its guard requires that integer to be negative. Before this change, `gamma review` returned `ANALYZED`. The guard was satisfiable by itself. The caller had no branching decision, so the check linking each branch to its request never ran.

The [new pass](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/event-admission.mjs) checks callers with one exit separately. It can reason about the conjunction of an input type, the actual argument, immutable context and the executable request guards. For an impossible send it still needs an execution that reaches this handler from a fresh start, with an independently reproduced SQLite refusal and rollback. A hypothetical unreachable state cannot stop CI.

[Tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-refusal.test.mjs) use the equivalent rail program. Changing a guard to allow exactly one positive number keeps the result open. Starting in the terminal state does too. Mixing two callers of one operation stops review only for the contradictory caller. The proof and replay are bound to the program and source location.

The [source inventory](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-rules-audit.mjs) turned up 58 single-exit callers in 48 programs, including deferred cases. Only the payout cancellation had a request guard. It sends up to two commands, so this pass leaves it open. None of the 48 gained a new stop from this change. The scale did. The earlier 26 branching tables retained all 65 cases.

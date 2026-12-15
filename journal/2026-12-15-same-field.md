# Which target did the handler read?

I was preparing to track retry counters and tried two enum fields named `target`. The machine saves Red. The caller sends Green. The handler matches the caller's choice. SQLite returned Yes. The old model proved the machine could never reach Yes in four states. Input coverage still passed because Pick was possible everywhere it should be. The impossible part was one of the two branches.

Both `match` and statement-level `if let` were using the last field name of a selection to decide which slot to read. The [new resolver](../compiler/src/codegen_tla/values.rs) starts from the saved binding and the inline fields of that state. An alias can preserve the source. An event binding, match payload or local declaration can hide it. Branch-local bindings disappear on exit. This also gives clocks and optional handles one place to check the base of a field access.

The [SQLite comparisons](../04-bench/verify-cli.test.mjs) distinguish reading the event, shadowing the state name, reading the saved value and using a saved alias. A separate `if let` control changes whether a request is created. The verifier leaves an unknown input choice open, which permits both outcomes. Only the concrete caller establishes which one ran. The scheduler and full Payout regenerated unchanged.

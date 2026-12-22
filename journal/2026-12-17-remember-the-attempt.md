# Why could an enum retry forever when a Boolean stopped?

17 December 2026

[North Yard](../04-bench/grain/README.md#saved-attempts) says `First` and `Last`. The old control model lost that fact because the enum was the entire state payload. Each timeout could take either branch. Rewriting it as a Boolean made the model prove a two-request limit. The code had the clearer names already.

The [model now follows the constructor](../compiler/src/codegen_tla/payloads.rs) when a nonterminal state holds one enum with no fields on any constructor. It tracks copies back to their source states and shares a column across states. An opaque write leaves both choices available. The [independent archive check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/saved-slots.mjs) checks the write on each edge as well as the value when the generated program runs.

I ran the 17 frozen programs. Sixteen apparent fair loops became one. R07 can still repeat a reservation after a crash. The two ways of representing the lab attempt give identical labelled control edges. A deliberate reset lets the third request through in SQLite. Changing the [model's initial value, update or guard](../compiler/src/verify/coverage/tests/payload_mutants.rs) fails the independent checks.

[Fourteen other programs](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/enum-chains.mjs) separate stopping after two through eight timeouts from cycling through the same names. All 88 Rust tests including the TLC controls and 76 focused JavaScript tests passed. These results concern reachable control and request counts. The original arithmetic failure remains visible.

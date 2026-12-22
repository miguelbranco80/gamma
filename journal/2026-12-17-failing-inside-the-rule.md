# What if a guard fails while checking its own input?

17 December 2026

The [meter](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/view-guards.test.mjs) checks a spare reading. The guard calls a function whose parameter can only hold 1. Offer 0 and the parameter check fails before the guard returns true or false. SQLite stores nothing. Our first search stopped there.

Offer 1 with an amount of 3. The request passes. A normal answer commits `Done(3)`. Reading the public ticket divides by zero. The same CLI and Rust binary now report the committed failure instead of stopping at `ANALYZED`. A separate [quote control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/view-admission.test.mjs) refuses 410, keeps the request outstanding and accepts 411. Only the accepted quote can demonstrate the broken ticket.

[Replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/view-replay.mjs) watches where the exception came from during the proposed decision. A failed rule can prompt another search with the relevant constraints. The original guards still run during the independent SQLite confirmation. We changed no proof assumptions or search limits.

Catching every arithmetic or parameter error as a refusal would lose a real failure. Moving the same call into a preceding `let` catches that mistake. It still fails on the calculation itself. A program that refuses all launches supplies no failing read.

# Keep delivery IDs opaque

16 December 2026

The first integer fix [copied the whole event](2026-12-16-one-zero-before-and-after-restart.md) inside generated decisions. A separate check of the loop argument immediately lost its evidence. Nine tests of recurring decisions or their independent proofs failed with “Handler inspected a delivery ID”.

The [cycle check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/iteration.mjs) reserves a replay with an unreadable incoming ID. A getter throws on any inspection. Although the program never asked for the ID, the new snapshot enumerated every field and triggered that getter. This was the right signal. The check would have had less power to catch a real read if we had simply removed the getter.

The generated handler now copies the [payload it binds](../compiler/src/codegen_ts.rs). The store still takes a full snapshot at admission. The keyed close can inspect its own evidence as before. I added unreadable delivery fields to the [direct decision test](../04-bench/automatic/zero-values.test.mjs) so that even a tiny arithmetic example exercises this distinction.

All 23 combined zero, recurrence, iteration and Lean tests passed on the rebuilt compiler. This is a narrower fix with a useful side effect. A payload-free reply no longer costs us a traversal of irrelevant fields inside a decision.

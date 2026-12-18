# Quiet and Notify both finish

18 December 2026

Two separate printer faults made a silent close send a notification. One exchanged the two bodies of an `if`. The other attached the names `Notify` and `Quiet` to the wrong handlers. A callback after reopening SQLite gave away both mistakes. Both programs finished in `Done` and the arguments of the notification were right. The earlier one-file review reported success.

The [dispatch check](../compiler/src/codegen_ts/readback/control.rs) uses the addresses of the original decisions during compilation. Two handlers can have the same source line. Each rendering now returns its position in the output and a reference to the decision rendered there. The reader checks the association and the intervening text without trying to recognize the whole TypeScript language.

A useful control came from a valid program that reused a timer name in two states. In a third state both labels could lead straight to the same silent fallback. Requiring those fallback names once each would have rejected a valid build. We check the set of names there and keep the order for explicit handlers and deferrals.

The [regressions](../04-bench/automatic/emission.test.mjs) now stop both faulty printers, even when the destination and individual arguments still pass. All 500 ordinary and diagnostic outputs in the compatibility trial remained identical.

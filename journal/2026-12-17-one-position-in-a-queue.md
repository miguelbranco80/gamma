# Which inputs stay queued after one reply?

17 December 2026

Seven [pairs of queued inputs](2026-12-17-two-inputs-one-yard.md) helped explain each successful reply. Pairs cannot tell us what happens to the rest of a long queue, especially if the new state treats moves and notices differently.

The [induction](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/remote-commit-proof.mjs) now chooses any position and input kind in the original queue. Until the scan reaches that position it remains buffered. A handler consumes it. After the first state entry, the destination can ignore or defer the remaining items by kind. At terminal entry it never visits them. These cases determine which positions remain. FIFO supplies the order between them. The same induction tracks which new work survives.

For the shop, the first notice to enter `Sending` issues the sole new dispatch. The queue keeps every item after it. In the edit that ignores moves, the proof keeps only the notices in that suffix. A mutation dropping one item in the solver step fails with the same final state tag, request count and timer. A store that drops or rewrites work only when four callers are waiting fails on a longer history.

The [independent shop checks](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/remote-commit-mixed.test.mjs) follow tickets and yards through up to 147 earlier inputs. All 83 related tests passed. The 54-program audit now includes six final commit certificates in addition to 365 reply decisions. The next open question is how the new order’s values depend on the earlier moves.

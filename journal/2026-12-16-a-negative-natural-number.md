# A negative natural number

16 December 2026

The [old report on payout](../04-bench/safety-attribution.md#which-nearby-mistakes-did-get-caught) described an admitted fraction and infinity. We checked again. Both are refused before storage today. One cent and the largest safe integer arrived unchanged after a deferred approval and database reopen. Altering a pending amount to a fraction or to another order's quantity stopped the claims.

A different experiment failed. We stored `Done(0)` and asked a `Nat` view for `n - 1`. It returned −1. Putting the expression in a field of a record had the same problem. The exported assertion for `Small = Base where self < 10`, with `Base = Nat`, also accepted 0.5.

The [generator](../compiler/src/codegen_ts.rs) now checks the complete result and makes exported assertions use the same type table as the protocol. A read can still fail after commit. The [source analysis](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/evaluation-snapshots.test.mjs) includes the declared destination even for a plain field copy. A change which clamps the submitted value to zero when negative proves the three direct outputs safe for fresh writes.

The inventory gained 25 unresolved assignments in the repair example. They copy data which is itself checked at commit. That suggests a stronger question about validated stored states.

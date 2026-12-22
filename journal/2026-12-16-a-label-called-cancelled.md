# A label called Cancelled

16 December 2026

Both submissions used the same scope, request ID and parcel in separate fresh stores. The caller cancelled one before printing. In the other, the printer received a write and replied `Printed("Cancelled")`. Both public tickets finished with `"Cancelled"`. As in the [earlier example](2026-12-16-a-shelf-called-collected.md), a printer implementing the full declared interface can do this. The demonstration adapter uses a narrower vocabulary.

The [comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/view-terminal.mjs) requires actual SQLite commits, a matching adapter handoff and settlement, and no issued write in the caller ending. Every public version must agree between histories. It cannot determine what happened outside the adapter.

I tried two small changes in the [executable controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/view-ambiguity.test.mjs). A `finished` flag answered the earlier completion question. It did nothing for these two finished histories. Giving `Stopped` and `Label(String)` separate constructors and exposing that distinction let the caller distinguish them. A rule forbidding the printer label excluded this pair as well, at the cost of refusing a reply. Those choices have different consequences for a real caller.

# One receipt in particular

16 December 2026

The original crate comparison tried eight receipts per tag. A single edit rejected exactly one reference in the lookup handler. It survived those examples. The equality question stayed open. This gave us a much better use for that open question.

I fixed the starting arguments, saved state and lookup to the values in one already executed path. The [search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/receipt-search.mjs) first asks whether one field change is enough to separate the terminal states. It can also vary several fields or the delivery clocks, while staying inside each call's timeout.

The solver chose `M-392`. With that reference, the same recorded request and matching move became Done directly and Investigate on lookup. That happened after a timeout and in a separate pair after changing the owner. [Another test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-search.test.mjs) needs a mark of 470003, an absence flag and the exact record ID. A guard denying that mark removes the observation even though the projection still proposes it.

The solver can be wrong about reachability. The ordinary generated code still makes both decisions against SQLite. The initial pair remains in the report. These examples cannot tell us whether an exception for that reference was intended.

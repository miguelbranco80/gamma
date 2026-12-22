# Who changed the letter?

16 December 2026

A payment amount changed between a decision and SQLite. We could detect it by proving an equation about the amount and checking it independently against the starting input. What about a note inside a record, or any other field outside that proof?

A simpler question has a wider reach. The decision has already built the request. Take a copy before the store touches it. Compare [the complete body](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#did-the-whole-request-survive) on the way out and after the restart. Check both recipient tables independently. Group by method and full body there, since the recipient sees no attempt IDs.

Changing an optional note from coffee to tea failed in the store, on settlement and at the adapter. We even caught an extra entry in the table that remembers duplicates. Reading only the ordinary log and looking up its entries would miss that row. A second control changed the payment posting in an assigned local call. The original caller supplied the expected value.

The 22 program runs supplied 20,083 comparisons across the crash schedules, including many views of the same request. The initial program can still choose to omit the note. If a reviewer cares, that choice needs a reference, perhaps simply the last release.

# Twenty-five requests, four slots

19 December 2026

A caller can submit another positive number whenever it likes. The program sends each number to a service. An accepted reply must echo its own argument. A handler divides 100 by the reply. Does it matter how many calls are in flight?

For this calculation, no. The [first implementation](2026-12-19-the-other-live-request.md) left it open. It could remember four requests in detail and had to consider an unknown fifth argument. I added an observation about all issues since entering the state. Start with an empty list. Keep a fact on each append only if it holds for the new value. Retiring a row preserves the fact for the survivors. A relationship with mutable state would need more work, so the candidates only mention the request and immutable context.

In a [SQLite run](../04-bench/automatic/core-delivery.test.mjs) I queued 25 requests and answered the last one first. The store refused 1 and accepted 25. The calculation returned 4. Allowing zero in either the caller input or the echo rule led to division by zero. Restoring the false nonzero fact by hand failed the induction check.

[Lean](../compiler/bin/core/Requests.lean) checks the abstract list argument at arbitrary width. The per-program proof uses SMT. The finite schedule still refuses an unbounded population. The arithmetic question no longer depends on enumerating a schedule.

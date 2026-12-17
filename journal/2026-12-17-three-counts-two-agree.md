# Who counted the missing parts?

17 December 2026

We asked an independent agent to use the documentation to write a new application. The [brief](../04-bench/depot/packet/BRIEF.md) calls for blind inventory checks, a possible third vote, a stock feed that invalidates earlier counts and a separate register. It compiled on the first attempt. The author sealed the example histories and the expected effect of each change before any blind reading.

The interesting error leaves nearly everything in agreement. With 40 on the books, X reports 19, Y reports 38 and Z reports 38. The register gets a discrepancy of two and returns a ticket. The handheld shows success. But the faulty request gives credit to X and Z. Only an observation of which earlier counter supplied the figure distinguishes it.

I ran `node 04-bench/depot/replay.mjs --details`. The [414 executions](../04-bench/depot/README.md) include six matching rewrites, fourteen source changes that disagreed with at least one history and two changes in the recipient alone. The original app, unchanged, can display a wrong ticket if the adapter returns a different one. A queue length of one is also consistent with two inserts. The [ledger](../04-bench/depot/observations.json) preserves which histories differed.

The next comparison uses the same code and brief. Keep automatic discoveries, reader judgments and the outcomes the author specified separate.

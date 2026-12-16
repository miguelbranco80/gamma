# Did we ever send that request?

16 December 2026

If a booking began in room A, the earlier type might still admit a request for room B. An upgrade now requires the requested room to match the original one. The [first check](../04-bench/automatic/upgrade-guards/README.md) correctly reports a restriction. That answers one question about the public protocol. It leaves the operator's question open. Can I reopen the room bookings I already have?

The [second check](../compiler/bin/model/guard-provenance.mjs) asks what all old sends have in common. Here the room always comes from the original booking. The guard can reject other values while continuing to admit this request. An earlier saved booking migrated from a third version still needs separate treatment.

In a [controlled trial](../04-bench/automatic/upgrade-guards/issued-matrix.test.mjs), all 48 rule changes were real restrictions. Half preserved admission for the original code's issued requests. The other half each turned up at least one rejection on a real saved instance. Two appeared only before replacement. That is why the initial reservation belongs in the test even when the code that updates it looks harder.

A restrictive protocol still gets a separate review. If SQLite ever contradicts the narrower proof, the verifier fails.

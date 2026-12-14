# Zero, one or two attempts

After adding [the sibling contract](2026-12-14-sibling-request.md), I kept `stay` and made two other changes to the first successful budget reply. I cancelled attempt 2. In a separate run, I sent a second compliance request. Each edit passed all nine payout properties in 50 states.

The [SQLite probes](../04-bench/verify-cli.test.mjs) look at raw rows. Both programs still held the compliance handle. One had zero active requests. The other had attempts 2 and 3. The first change disappeared because the exporter ignored cancellation by number. The second disappeared because the union of two sets containing the same name still has one member. Even our normalized trace had already removed duplicate names.

The [export check](../compiler/src/codegen_tla/outbox.rs) now follows pairs of operations that might coexist in a state. If a reply for A starts C while B is still live, a reply for C must not start a second B. A separate test keeps A and C alternating and then deliberately makes that mistake. Ordinary retries still work. Potential overlap or a cancellation by ID on a `stay` path now yields `unverified`. Ignoring data guards may reject a program whose own logic prevents the overlap.

There is a useful distinction here. Counting live requests is necessary even for a claim about presence. After a reply settles one of two attempts, there is still one left.

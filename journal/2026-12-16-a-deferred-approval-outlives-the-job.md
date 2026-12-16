# A deferred approval outlives the job

16 December 2026

The inspection report showed `Approve` queued in a terminal snapshot. That is plausible business behavior. A compliance check can fail while an early approval waits. What happens on the next deployment?

[Two concrete histories](../04-bench/automatic/terminal.test.mjs) start real generated machines, defer an approval and deliver answers through SQLite. One payout reaches `Rejected` and one scheduler reaches `Cancelled`. On reopening, `store.upgrade` used to reject both, even with exactly the same program. A terminal has no approval handler. The validator expected one for each saved row.

The store now distinguishes a waiting caller from history left when replay stopped at termination. A completed instance can keep the exact rows. The event must still be a declared caller input of the right shape. Where a queue exists a migration cannot turn a live queue into history or bring completed work back. The [tests](../runtime/tests/terminal-deferred.test.ts) include malformed events, an altered terminal bit on the current schema, replay finishing midway through two inputs, and upgrades in either direction. For older schemas the store still relies on its saved terminal bit.

An automatic observation helped us formulate an operational question, then an independent execution answered it. The compiler had no reason to declare every unused approval a business error.

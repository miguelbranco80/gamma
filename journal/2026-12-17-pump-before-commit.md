# Can a rolled-back reservation reach the provider?

17 December 2026

I was trying to bound adapter calls from the time between queued writes. A [seat reservation](../04-bench/automatic/handoff/README.md) exposed a more basic problem. In one fresh store, the provider could see six calls for one committed hold, with both clocks fixed at zero. A preview between tries gave the six calls different IDs.

The callback to `withTransaction` must be synchronous. Returning a promise already threw. But starting the worker ran all the way to the first adapter call before the callback could return that promise. By then the provider had written its own SQLite row. Checking for the promise could roll back the worker's record only.

I also tried a plain synchronous callback with no worker. Three rollbacks left no instances and no commands. All three `execEmit` notifications still ran inside the open transaction.

The [runner](../runtime/src/runner.ts) now refuses both pump methods synchronously while SQLite is in a transaction. The [store](../runtime/src/sqlite-store.ts) keeps nested notifications with their savepoints. On outer commit it detaches them before calling any observers. If one fails, siblings still run and the exception reports that the commit already happened.

The generated client now produces one provider call in both variants. Disabling the guard in a private host restores both six-call results. That removes one way for a worker to act before commit. It leaves direct host calls and reliable notification delivery outside the guarantee.

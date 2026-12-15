# Check the original before taking the work

We tried the [same changed orders](../04-bench/delivery-audit/orders.test.mjs) with a synchronous comparison inside SQLite. The host knows a separate order for instance `one`. A wrong input fails before initialization. With a changed order and two matching requests on disk the first pump fails. The attempts remain pending at generation zero. Repairing only the order exposes the incorrect requests. After restoring both, the next worker sees the compliance refusal and no payment.

[The store](../runtime/src/sqlite-store.ts) gives the verifier a detached copy of the machine parameters. The host supplies the original by instance ID. A promise does not count as agreement. The same check runs on events and upgrades. The [local queue experiment](../runtime/tests/local.test.ts) changes one caller’s context before assignment and again before the Writer answers. In both cases the transaction rolls back.

This leaves a configuration question. We opened another worker without the callback. It accepted the changed order on upgrade. A connection opened even before the checked worker took both smaller requests. Making the check an option on one connection is insufficient when other workers can take its place. A restart needs to know that a previous decision depended on the comparison.

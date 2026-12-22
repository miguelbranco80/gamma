# Kill the Writer as well

16 December 2026

A local call changes the crash question. The caller can survive, the Writer can have a claim and the service can have accepted the write. Did the right answer become durable for the right caller?

The [new experiment](../compiler/bin/model/recover-local.mjs) selects a peer from the declared interface, or takes one from `--peer`. It uses the actual SQLite queue and kills processes across assignment, remote recovery and the local reply transaction. A synthetic witness accepts an unchanged answer to a single request containing the subject. It cannot certify the authority of a real recipient. One caller participates in each batch.

The [controls](../04-bench/automatic/recovery.test.mjs) changed a Writer to immediately repeat a write on uncertainty. They also changed the store to save the subject in place of an answer, then let a stale generation settle a read. Each change produced a detectable difference.

All 22 entry points ran with no claim files. Two pairs exercise the same configuration from either side. The [driver](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/exercises.mjs) compares those histories before counting them once. The resulting 20 configurations ran 221 process kills and rejected 201 stale or duplicate deliveries. Five repeated an operation and payload under at least one synthetic schedule. Some of those answers may be impossible for the real service.

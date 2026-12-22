# Holding the publishing partner fixed

16 December 2026

A tighter rule about a blob identifier looked like a restriction on a publish job. Was that old exchange reachable? The job has a local Writer, so the first attempt to run it alone could not answer.

The [restart comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/guard-history.mjs) now finds the Writer supplied with the previous program. It holds that peer fixed, queues the original remote read through the real task, and tries the same reply before and after the change. The service can report a different digest from the one requested. With the rule omitted the old program accepted the simulated reply and queued a publish for the returned digest. With the restored rule the new one rejected the reply. The test stops before the Writer takes the job.

Both an unclaimed command and one already handed to the adapter produced the difference. The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/upgrade-guards/caller.test.mjs) also check a matching digest and a missing partner. An arbitrary replacement Writer cannot serve as evidence for the previous release.

That makes six concrete histories on three reply routes when restoring rules on the stripped applications. Nine of the 28 comparisons still could not be translated. A demonstrated change might be a deliberate correction. Someone needs to decide what to do with the work already in flight.

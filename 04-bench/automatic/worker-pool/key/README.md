# Independent controller test

Complete the [blind read](../README.md) first. After building the compiler, run this from the repository root.

```sh
node --test --test-concurrency=1 04-bench/automatic/worker-pool/key/worker-pool.test.mjs
```

Every committed occupancy count should trigger one resize command, even if it equals the requested target. Busy workers and the configured target can differ. Queue the larger of the latest target and the number of occupied workers. Each correction replaces the previous order, including zero. A positive acknowledgment should lead to Recorded exactly when its number matches the command.

The [ten input histories](histories.mjs) and [expected results](expected.mjs) stay outside review. The [controller](recipient.mjs) has its own SQLite database. Each pool starts configured for 42 workers. The controller rejects a target below the occupancy reading. Two stale responses deliberately differ from the configured number. The tests cover uninterrupted runs, a process exit while the occupancy read is outstanding, and a recovery owner retrying that read. A late correction arrives after the write was queued. Separate controls cover read failures and a provider that falsely confirms a different stored target.

| Version | What the owner sees |
| --- | --- |
| base | Correct target and response |
| b1 | Equal counts skip the command and report Recorded |
| b2 | A larger response also reports Recorded |
| b3 | Equivalent helper and reversed response test |
| b4 | A target of zero is lost |
| b5 | The response is compared with the caller target, even when more workers were required |
| b6 | The order can undercut active leases and be refused |

The local controller keeps the occupied count fixed per history. In a real pool the controller needs to check live leases when applying a change. The tests say nothing about future utilization, provider availability or exactly-once remote effects.

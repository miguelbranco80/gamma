# One scan at two times

17 December 2026

A transfer starts with a dock inspection. A driver can scan before the offer exists. The worker queues the scan during inspection and handles it when the offer opens. Another way to deliver the same scan is to wait until exactly the end of the window.

The [first trial](2026-12-17-can-the-van-take-two.md) showed an incomplete scan rule for the original program. Yet Z3 could check all three exits. Our own test took a direct example, moved the scan earlier and required the replay to take the same exit. The payload was unchanged. The decision clock was different.

We now [check both decisions](../04-bench/exp12-transfer/README.md#why-does-the-same-scan-finish-differently) at their own instants, require matching context and prior data and keep the link to the original input. On a live scan, try the boundary and adjacent milliseconds when the alarm and saved date agree. Preserve the earlier schedule on repeated submissions and single-exit handlers. A first attempt displaced a useful ordering comparison. A second trial exposed a case where an executable guard would have rejected the new sample.

The test varies one ID or the other with independent schedules on each version. It also reads the actual queued write and alarm. Deferring a scan affects time as well as order. A change of answer in such a test can be the best evidence that the program works.

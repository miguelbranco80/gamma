# Killing the worker inside the tool

The [original Pi demo](https://github.com/miguelbranco80/durable-workflow-demo/tree/00c8a40d1b4186902ec53baf5fb38b8eb4970f83) killed the worker while waiting for approval. QuickJS and djs both passed. Moving a second kill inside the final tool changed what a successful run meant. Pi invoked the tool twice with the same task ID. The tool kept one record. Removing its duplicate check left two records and failed the original assertion on both engines.

I [ported the parent](../04-bench/exp7-pi/proposal.gamma) to Gamma and ran it with a real Pi conversation using scripted responses. Looking up the receipt avoided a second call after the write. Moving the crash just before the write left no effect and no automatic completion. Retrying solved that case. It also recreated the duplicate unless the recipient remembered the operation. I would choose the recovery action based on the recipient's promise and keep that choice visible in review.

The [scheduler comparison](../04-bench/exp7-pi/README.md#pi-scheduler-on-cold-open) made me less confident in a separate wake rule. A short Gamma function could request a pass for each stranded Pi case. Simply resuming once also worked. In Gamma itself, changing one host condition stranded a recoverable write. A useful interface would return the next action with the durable work that justifies it, then test a host that follows only those instructions.

TLC rejected skipped approval and blind replay. A shorter delay and a false storage acknowledgment took independent checks. [Commands, results and limits](../04-bench/exp7-pi/README.md).

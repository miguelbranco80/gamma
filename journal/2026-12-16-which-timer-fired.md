# Which timer fired?

16 December 2026

Turning on [required examples](../compiler/README.md#checking-a-contract) for all sixteen existing policy questions produced an unexpected discrepancy. We read back the two accounts of the same history in the archive. On the fifth payment request, the proposed script said timer one had fired four times. The actual trace said timers three, four, five and six.

The search only needs a position among the active timers. It was picking the first one each time. The [runner](../compiler/bin/model/scripted-run.mjs) checks the due event, resolves it to the durable timer identifier and lets the pump fire it. We had copied the proposal into the report even after confirming the real delivery. The payment decisions and proofs were unchanged. Six inputs across three examples were wrong.

We now record the delivered input. Rechecking all 35 examples against the committed trace found no difference. The [CI reader](../scripts/witness-evidence.mjs) also compares requests, reply generations, reopens and final projected answers. Against the earlier archives it rejected exactly the three affected witnesses. The [negative controls](../scripts/witness-evidence.test.mjs) retain a mutation of the timer ID even for an alternative path.

The owner still writes one question. The review can show a particular way to satisfy it, the claim the model checked and any disagreements between them.

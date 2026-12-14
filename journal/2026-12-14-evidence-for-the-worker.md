# What the worker evidence needs to say

A command can stay green after someone removes a property. The [worker audit](../scripts/worker-evidence.mjs) now checks the reviewed worker template and the progress starting states, including the three places where the Pi parent owes progress. It checks the nine control runs separately. Two of those are *supposed* to finish without a violation. They show why eventual progress alone misses a sleeping worker.

I reconstructed the expected decisions from the saved TLC graphs and compared them to the predicted and observed SQLite records. The payment ID mutation stays in the report. It is an important example of a program change that the projection cannot distinguish. The [Lean check](../04-bench/exp7-pi/driver/model/README.md#which-deadline-should-the-worker-report) retains the theorem, the individual violation proofs and the actual observations.

I tried fifteen changes on temporary copies of the reports. Removing properties, dropping a replay, changing a payment ID back, silently editing both sides of a comparison, adding a proof dependency and substituting a different proof hash all failed the audit. Both originals passed again. The graph comparison also passed with the second local TLC build.

This detects missing or inconsistent evidence. The audit shares the graph reader with the experiment. A mistake in that reader still requires another observation, such as the live-client tests.

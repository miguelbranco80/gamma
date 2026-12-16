# Before the store gets a chance to copy it

16 December 2026

Writing a timeout of 1,001 ms instead of 1,000 ms is invisible to a byte-for-byte comparison before and after a reboot. It is also a perfectly good duration. We needed to compare against the decision that created the request.

[Recovery](../compiler/bin/model/recovery-dispatch.mjs) now captures command settings before the generated decision returns to the SQLite interpreter. The crash worker passes those settings out alongside the trace. The new worker can compare the original intent with the saved rows, active and inactive, and with a real adapter call in the simulated schedule. Reclaiming a read increments its generation. A fresh retry gets a new attempt and can have a different timeout and deadline. The caller and Writer can both have attempt one.

We [changed only the second-generation timeout](../04-bench/automatic/recovery-dispatch.test.mjs) at dispatch. Ordinary execution passed. Restart review failed. Extending a cutoff in the store by two days failed too. Changing one second to eight in the source passed because the entire path agreed.

The 22 stripped programs yielded 256 process kills across 20 distinct configurations. Eighteen entries exercised dispatch checks. Only two used a cutoff. These are laboratory histories. The production store does not acquire an independent copy of the original decision by running this experiment.

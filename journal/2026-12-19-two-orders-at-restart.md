# Two orders at restart

19 December 2026

The first attempt to reuse our successful queue runs made an excellent looking comparison. It reached exactly the same decisions. Every restart image had an empty queue.

The earlier [transaction experiment](../compiler/bin/core/group-run.mjs) kept the order of handler execution. It also knew which events had arrived early. The restart reader took the handler list as its script. That works for an ordinary message. Replaying both approvals after the final check answers a different question from restarting with two approvals already on disk.

The recorder now keeps each real arrival together with the position of the resulting publication, its trace and the inbox and consumed IDs as seen by a second reader. The [reader](../compiler/bin/core/checkpoints.mjs) checks the recreated database against those observations. It refuses queued runs missing the input order. On Payout the captured envelope can be at revision 2 or 5 around the final check. Revisions 3 and 4 are real decisions inside that commit. A deployment cannot start there.

The smallest [control](../04-bench/automatic/core-defer.test.mjs) uses a mill. The operator asks to unload before requesting a cut, then starts the machine. The mill must start, cut and finally unload. With a recalled item a longer test also crosses three releases on the same store. These cases give direct checks on both the input order and where to stop for a backup.

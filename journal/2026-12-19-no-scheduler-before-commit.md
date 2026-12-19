# No scheduler before commit

19 December 2026

The label printer has two strings. The program sends a name ending in `/abc`. Its rule expects `/other`. The interesting observation is the veto on the first attempted decision. The caller's arguments were valid and the transaction never created an instance.

After adding [scheduler checks](../compiler/bin/core/eligibility.mjs), I ran the [string tests](../04-bench/automatic/core-text.test.mjs) as part of a separate change to retry evidence. The same rule was now merely possible. Reopening the database succeeded. The new reader immediately asked for the revision of a missing owner. The bounded search retained the diagnostic among unsuccessful attempts and lost the original confirmation.

The scope of an observation has to start where its subject exists. [Replay](../compiler/bin/core/replay.mjs) still checks the unchanged database on reopen. It now starts the per-instance wake record only after a real initial commit. The test requires the veto on decision one, no issued command and no worker or scheduler history. It also keeps the separate failure to demonstrate a first commit.

The scheduler proof was unaffected. The regression was in the integration of two evidence sources, and an existing test for a different part of the verifier exposed it.

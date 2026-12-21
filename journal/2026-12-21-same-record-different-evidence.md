# Same record, different evidence

21 December 2026

The [build coordinator](../04-bench/exp16-transfer/build/app.gamma) makes a stage from the plan, track, index and prior bundle. On reply the author compares the echoed stage to the stage that should be running. This is exactly how I would like to read the check.

The core verified nine of twelve branching handlers against the source. The three missing handlers were the two stage successes and the package success. I tried [changing only those comparisons](../04-bench/exp16-transfer/fields.mjs) to list all the fields explicitly. All ten execution scenarios passed on both versions. Source coverage rose to twelve branches and all 295 assignments.

That unlocked the finite schedule. In one report the owner invariant about at most two assembly requests remained open, but the decision table gave an upper bound of two and SQLite reached two. The gate accepted the requested peak. Removing the retry flag then led to three requests in SQLite and a refuted invariant.

This explains why I would prioritize validating the translation of ordinary code over inventing a new way to write assembly policies. The proof can already do useful work once it sees the program. A user repeating every field of a record creates another place to omit a check when the record changes.

# Why did the pending work disappear?

17 December 2026

A museum takes humidity readings. We reversed one subtraction in the public card. A reading of 61 commits successfully, but reading the card asks for a negative natural number. Review correctly found that failure. It also said pending work changed from an empty list to an absent value. Independent SQLite runs showed no outstanding work in either version.

The comparison built a decision and read all the views in one operation. One failed read threw away the evidence of the commit. We now [retain each read separately](../compiler/bin/model/compare.mjs). A name like `views.v1` identifies the failed card. A real change to pending work or a timer can appear alongside it. Equal failures alone give no assurance of equivalence.

We tried [196 pairs](../04-bench/automatic/compare-reads.mjs) of first decisions with actual SQLite stores. The observed category matched in each case. The [regressions](../scripts/compare.test.mjs) include two unreadable cards with the same error, a changed second view, an earlier decision failure and a valid user record that looks exactly like the error object.

This fixes what the comparison says happened. Long values in a short report can still be hard to interpret. The sampling limit remains.

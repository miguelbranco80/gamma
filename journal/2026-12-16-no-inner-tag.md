# An absent result has no inner tag

16 December 2026

A successful result inside an optional value exposed a missed equivalence. Write “if tracked, Some(Ok(parcel)), else None”. Now reverse the test and exchange the branches. Both valid programs did the same thing in SQLite, but the new helper check declined to prove it.

The representation had filled in a false success flag on the absent side. That looked like an error arm to a later part of the comparison, which went looking for an error payload neither program could construct. We can keep the known tag from the live branch as a placeholder under an absent parent. The outer presence test still decides which data matter. [Changing a real success into an error](../04-bench/automatic/refine-structured.test.mjs) continues to block a proof and changes the stored result.

The [independent check](../04-bench/automatic/refine-structured-matrix.mjs) uses six records, three budgets, nine backup values and nine inputs. We ran all 1,458 combinations against each of 44 edits. All 17 equal edits proved in both directions. All 27 differences stayed unproved, including five with failing computations. That is exhaustive over this small input type. A solver model by itself still leaves a release comparison unverified.

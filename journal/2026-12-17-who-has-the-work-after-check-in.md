# Who has the work after check-in?

17 December 2026

The [museum loan trial](../04-bench/auto-holdout/museum/README.md) caught a missing custody update by comparing two versions. Looking at the edited version alone, I wanted to know whose name the desk had on file after the work came back. The first summary gave no clue. The state proof already had the answer.

[Group the equalities](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/state-inputs.mjs) for the same saved field across states. In the original, only `Away` has the borrower. Edit G keeps the borrower in `Inspecting`, `Stored` and `Referred` too. Require an actual SQLite history showing the change between two distinct values. For each additional state named in the summary, require a committed example. This avoids telling a story from a proof about an unreachable state, or from two people both called “requested”. A test changes a saved value after commit to check that a disagreement stays visible.

I reran the ten files separately and against the original. Nine standalone summaries showed custody. The tenth stopped on a failed read. Only G kept the borrower in storage. The paired verdicts stayed the same. Of 191 earlier single-file reports from `832867c`, 189 had successful induction and none supplied such a group. This explanation fills a specific gap. We still need examples from other applications before judging its reach.

The code establishes agreement with an input in a named state. A museum employee supplies the reason that agreement is surprising.

# The fifth wait

19 December 2026

Try a migration that resets the counter only at five in [Payout](../04-bench/automatic/core-upgrade-standalone.test.mjs)'s retry wait. The earlier reader accepts such a record. The new reader accepts it too. The generated migration changes it. All three observations hold even though there is no way to enter the wait with that counter from a fresh start.

We now ask the [same question on each incoming decision](../compiler/bin/core/frames.mjs). Use the earlier invariant, the guard for a successful step, its saved values and the earlier launch arguments. Can the typed failure still occur? On both ways into the retry wait, Z3 says no. Changing five to four leaves a possible failure.

I wanted a small test where we could count *all* the alternative migrations. A [signal](../04-bench/automatic/core-upgrade-frames.test.mjs) has three legal values. The constructor keeps the tag and clears the Boolean. Of the 27 maps back to that type, only one keeps every legal value. Three keep every reachable one. The checks agree with the generated code for all 27.

The two questions belong in the report together. A fleet that includes imports or a previous upgrade has no automatic right to the old fresh-start invariant. The narrower check is useful precisely when we know how those rows were made.

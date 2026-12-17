# Only one report differed

17 December 2026

One of the [22 recall edits](../04-bench/exp9-field-recalls/README.md#what-was-hidden-on-the-screen)
saved the correct ticket and displayed “Order on file” instead.
The earlier readers could see the saved ticket. They could not tell
what was shown. The decision report exposed a conditional choice
without the two texts.

We reran the 68 commands at `7652e42` and compared the new decisions
packets with the previous ones. Twenty-one files and the assignment
were byte-identical. Only the report for `de46` changed. The total
line count fell by one.

Two independent agent readers each had the same owner brief and all
22 decision reports. Both called out the missing ticket. Both also
identified the other fourteen mistakes and both policy departures,
and accepted all five refactors. Each had been free to say unknown.
The earlier group left that one edit unresolved.

That is evidence about the usefulness of displaying the two possible
answers. The source had already supported every judgment. The
readers changed between trials. This was a familiar example selected
because of the previous miss. We need a different program before
generalizing from it. The [shared runner](../04-bench/automatic/reader-trial.mjs)
keeps the assignment and answer key separate from the compiler.

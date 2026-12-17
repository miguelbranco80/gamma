# Which twelve samples did we measure?

17 December 2026

The [cue meter](../04-bench/exp10-cue-meter/README.md) is a different
kind of application. Nothing is being paid or reserved. What matters
is the order of gestures, their effect on an absolute cursor and the
exact interval of a file read. At the end of the recording, a jog
back by twelve frames should expose twelve samples. A jog before an
absolute seek has a different meaning.

One agent wrote the application and fixed the answer key. I kept
only the exported sources for the compiler, then saved all
[47 results](../04-bench/exp10-cue-meter/RESULTS.md) before opening
the key. The comparison reproduced eight mistakes and three deliberate
changes. Without the original, all sixteen programs completed analysis.
That distinction matters more than a single success percentage.

Two harmless helper changes remained unproved. Reordering a record
constructor and swapping the branches of a minimum both ran into
the same issue. The type of a cursor permits a frame past the end.
The ordinary helper check therefore has to consider a negative
remaining length. A comparison that insists on success for every
typed input can miss equal failures.

The independent audio test also caught an adapter that lost the
loudest negative peak. Both versions return a perfectly legal
number. A check of the file contents lives on the other side of
that boundary.

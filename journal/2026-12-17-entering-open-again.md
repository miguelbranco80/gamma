# What can see the entry marker?

17 December 2026

The last of the seven matching edits on the [radio desk](../04-bench/aircheck/README.md)
changes what happens when a producer signs their own cut. Both versions
show the same request for another DJ. One stays in `Open`. The other enters
`Open` again. The raw result returned by the generated machine changes.

That distinction can matter immediately. In [the controls](../04-bench/automatic/view-split/displays.test.mjs),
reentry moved a timer from two seconds to two and a half. In another case
it cancelled an outstanding request. Equal screens at this instant would
be poor evidence for identical future work.

The [display comparison](../compiler/src/refine/normalize/projected.rs)
can now set aside this marker when it checks both versions. There must be
no timers or deferrals and no way to issue a request into that state,
including a send in a handler that stays there. Only payload-free
self-transitions qualify. The ordinary comparison still includes the flag.

I reran the actual radio edit. The release stays in `REVIEW`. The two
versions have equal declared views, completion status, ordered outputs
and guards on fresh starts. The short report also identifies `Open` on
`Sign` as the place to look for a changed entry flag. This answers the
station's question while leaving the JavaScript caller its own decision.

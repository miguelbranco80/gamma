# Can you spot the missing team from one file?

17 December 2026

Give nine volunteers to the open field. One short report now gives
`floor((9 + 2) / 4)`. The organiser expects three teams. You can
spot the missing team without a previous version, an invariant or
a failed test. The tool would have shown the same formula to someone
who meant to use it.

We [repeated the reading](../04-bench/litter/README.md#second-reading-at-8e06e09)
with two new agents. A clean build of `8e06e09` reproduced the
18 short reports byte for byte. The first pair of readers found
three departures each. Both new readers found all ten. Every command
exited zero. We already knew what this application needed when we
changed the checks, so this measures improvement on a familiar case.
It says little about a new program or a human reviewer.

The eight remaining reports were identical. Both readers left all
eight open. One wanted the effect of cancellation during counting or
route selection. Another wanted to know if a message queued once could
reach the adapter twice after restart. Both questions have answers in
the program and runtime that we can try to verify.

One of those eight edits only changed the phone adapter. The source
alone has no evidence for the extra team it saved. The [independent
recipient check](../04-bench/litter/README.md#does-the-phone-save-the-queued-count)
can see that change when given an actual record.

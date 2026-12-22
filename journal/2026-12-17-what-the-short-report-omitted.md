# Did the solver miss the wrong duration?

17 December 2026

I changed one variable in a [reading experiment](../04-bench/gallery/README.md#one-build-two-ways-to-read-it). Two AI readers received the eleven-line review of each anonymous version. Two fresh readers received 130 to 148 lines instead. Same brief, compiler at `6e4ec80`, sources and voting rule. I sealed votes before scoring. I then regenerated all forty texts with that compiler and compared their bytes.

A visitor selects the ten seconds from 10 to 20. The request sends 20 seconds. This can satisfy an upper bound on duration. The complete report shows which expression supplies the argument. Both long-form readers caught the mistake and thirteen others. Both short-form readers found six. Six departures shared a short report with all six matching edits.

Run `python3 -B 04-bench/gallery/review.py` and repeat with `full`. Every one-file verdict was `analyzed`. All four readers left the six matching versions undecided. There is no human timing evidence. The readers used the editor's intent to judge facts Gamma derived from the code.

The long reports had ambiguities too. “Matching Consent” referred to two histories receiving the same input. Both readers wondered whether someone had approved the stored draft. The [printer](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/exchange-text.mjs) now says which runs received the same input. The sealed reports retain the original wording.

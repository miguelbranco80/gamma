# What did we still have to say?

18 December 2026

The publisher asks the repository to find a change. Suppose the repository must echo the change it looked for. That is useful only if the lookup itself names the right change. I expected we would need another check to say that explicitly.

The [assignment proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/prior-reply-assignment.mjs) takes a candidate copy of the first caller's record and checks every point where the program could issue a lookup. It also checks the saved record after every step, including moving to the second caller. Changing just a retry broke the first check. Changing a saved field broke the second. Both edits left a passing example.

This let us [keep five rules](../04-bench/automatic/upgrade-guards/README.md#what-if-the-next-release-keeps-only-five-checks) in a candidate spanning nine programs. All 27 request predicates and eight reply predicates from the earlier versions held under their respective assumptions. I removed each of the five separately. Every removal produced a committed counterexample. Losing `located_edit` broke three earlier reply requirements at once.

This result has two costs. Someone picked the earlier programs and wrote those requirements. Someone also picked the five. The experiment measures how much follows from the executable decisions and a few incoming checks once we have a baseline. It gives no reason to erase working defenses in the originals.

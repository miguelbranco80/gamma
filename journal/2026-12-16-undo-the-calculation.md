# Working backwards from a failed comparison

16 December 2026

The [original blind spot](2026-12-16-previous-release-as-evidence.md) was a changed payment that required `cents * 2 == 24690`. We could ask Z3 about it at startup. A change in the middle of a sequence could still go undetected. In one example the amount is submitted by a caller and compared only after another event.

The [probe](../compiler/bin/model/value-probe.mjs) now records the operations it actually observed. In reverse order it asks what one operand would have to be to make a later equality succeed. Multiplication needs exact divisibility. Integer division can have several solutions. With strings it can remove a known prefix or suffix. All of these are guesses since another unrelated field can hold the same number. The ordinary program still needs to reproduce a difference.

[Two controls](../04-bench/automatic/revisit.test.mjs) matter here. An arithmetic comparison at a later event now reaches `12345`. Combining two inequalities to demand the same amount still evades the search. The applications are equally capable of going wrong. Different spellings of the same calculation can still produce different coverage.

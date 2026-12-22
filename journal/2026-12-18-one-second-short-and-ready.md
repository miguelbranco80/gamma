# One second short and still ready

18 December 2026

A result can be correct to the second while the announcer has a
second to fill. The [radio policy change](../04-bench/exp13-radio/edits.mjs)
leaves the same three possible labels. Even an example for each can
hide the change. The edited program still sometimes says `"Ready"`
at zero drift.

The [range check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/result-bands.mjs) tries the
constants in the calculation. Ask which labels are possible in each
interval. The final check compares the two real output terms on every
covered decision. Each label must imply its displayed range and the
range must imply the label. The proposal and the solver model used to
find the example can both be wrong without establishing a false range.

For a two-value interval containing zero, the search now prefers the
other value. A fresh run gave `"Ready"` at minus one and a different
[workshop program](../04-bench/exp14-split/edits.mjs) gave `"Seated"`
with one waiting. Another packing example calls exactly 256 pieces
empty, with the same other label on either side. The single-interval
explanation declines that example.

The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/shared-calculation.test.mjs) also
move a boundary by one in the proposal alone. Both ranges stay disjoint
and ordered. The final check still rejects the change.

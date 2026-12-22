# An extra name hid an input

18 December 2026

A program with `x: Int` took one of two exits according to whether `x` was positive. Adding a completely unused input of type `Marker`, defined as `Option<Int>`, made our two accounts of the inputs disagree. We had temporarily left this comparison open.

The scalar plan now follows plain names for options and results. The [SQLite example](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/induction-inputs.test.mjs) takes the next step and carries a result through a saved state, a helper and an incoming event. An accepted ticket contains either nothing or a positive quantity. A refusal can carry a string. The quantity matters only under the right pair of tags. Requiring it on every path would discard legal callers. Ignoring it on every path would admit zero.

We also had to take care with the projection limit. A new optional field at the front of a wide record should never take away a previously represented field farther down. Old fields keep their places. New claims use room left over.

This closes the original unrelated comparison. A rule on the entire sum still needs its own admission test. The [control](../04-bench/automatic/guard-source.test.mjs) for the unused input now requires independent agreement on the branch.

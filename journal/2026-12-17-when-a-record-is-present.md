# Which optional record survived?

17 December 2026

When the producer chooses `Take`, the radio desk can have a selected recording or an empty slot. Our first event checker excluded both paths whenever an option appeared in the handler. This gave up a useful question even when the decision itself was simple.

The [option check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-optional-fields-did-the-event-save) first reconstructs the optional fields from the generated wire types. It compares that inventory with the projection used in the solver. To claim a copy it checks presence on both sides and all active payload fields. It can also justify unwrapping a value where the rule implies presence. Inactive payload symbols confer no information.

The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-options.test.mjs) turned up a less obvious mistake. An accepted source record can contain an extra property of type `Empty {}`. Throwing it away preserves every scalar. The earlier proposal called that a copy. SQLite showed the different objects. The source check now declines the claim before replay. This concerns comparisons across shapes. Two values of the same validated nominal type can both be required to have the empty field.

The focused suite passed 27 tests. The 47-program audit now confirms 15 of 22 branching caller and timer handlers with 35 exits and 36 examples. This small gain let us test the representation separately. Seven handlers still need more expressive conditions or better evidence about a whole delivery.

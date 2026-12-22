# Which reservation did we ask for?

16 December 2026

A [reservation](../04-bench/exp6-first-use/rooms/main.gamma) has a room and a slot. Both are strings. After an uncertain write, a one-word change in the recovery handler asked about the room twice. The model visited exactly the same states. In SQLite, the slot issued before the worker died was `"slot-1"`. The slot queried after restart was `"room-1"`.

The [check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/lost-replies.mjs) uses two independent pieces of evidence. The control path selects a read after a lost write reply. The source tells us where each argument comes from. One recovered command and the first following read can add a concrete example. Keeping those separate matters. In a second [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/lost-replies.test.mjs) a constant payment ID and the real one matched on the sample.

The scheduler and payout log an event in between. Following the first read through a log made three more observed comparisons possible. We stop at another decision. We also decline to attribute a read when several writes were in flight.

That still leaves the question a maintainer has to answer. Does the calendar identify a claim by room and slot, by ticket, or by something else?

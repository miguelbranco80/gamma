# One release, two codes

17 December 2026

I thought we needed more inference to explain which chip can release a batch. In this case the [event rules](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-code-releases-the-batch) already knew the whole answer. The short report favored decisions that queue something or set an alarm. Release just changes a state tag.

We now show the actual comparison and both outcomes when all the listed fields survive unchanged. With chip Slate-A and order Mix-81, submitting Mix-81 leaves the original waiting for sign-off. The changed program releases Slate-A. The [public client test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-brief.test.mjs) exercises this difference independently of the example found by the solver.

An alternative enters the same state again after a wrong code. It behaves the same here in the shop examples. We spell that out separately from staying in the state. In a different program the distinction can change the lifetime of a timer.

Dropping a field on the unsuccessful path or replaying another input within the transaction invalidates this shorthand. Keeping these checks close to the formatter matters. A correct proof in the detailed report can be easy to misread once the exceptions have been removed.

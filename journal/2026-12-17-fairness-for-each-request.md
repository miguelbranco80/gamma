# What if the desk keeps answering the second request?

17 December 2026

In a disposable compiler experiment we let an overlapping retry go through a projection that counted pending requests. A retry could collapse into the same name. Correcting just the count let the small control model finish, while an independent reader still rejected its treatment of a pending reply.

We gave [TLC](../04-bench/parallel-replies/README.md) an ordered queue instead. The generated table describes a checked decision for each saved state and reply tag. TLC chooses which position answers. A separate explorer supplies the initial images and every expected successor. The two agreed on all 24 choices for returns and 87 for crates. Removing a choice still failed on equal requests.

A service that keeps replying can answer the newest request over and over. TLC produced exactly that cycle. A sufficient assumption is that the oldest eventually receives a reply or re-entry cancels it. The position of any surviving attempt then decreases on every such step. We also tested an overstatement. Requiring an actual reply to the oldest even on cancellation excludes a valid run.

Both examples can still time out forever. They can also finish without an ordinary answer to every starting body. Neither property was supplied to the application.

The [experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/parallel-replies/replies.test.mjs) checks individual launches. No existing control projection, declared policy or release check has been relaxed.

# Can the same text remember two different pairs?

17 December 2026

The only unanswered field among the first 37 event rules was [Pi's alarm message](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-two-different-pairs-send-the-same-message). The compiler knew how a direct append was assembled. But after a helper call it discarded the result if there was any join in the body. That protected us from mistaking an arbitrary string chosen by the solver for an actual output.

For event equations we can do better. Keep the exact append returned by that expression. Require all its leaves to be literals or input fields. Leave a choice between appends unanswered. The ordinary projection used for other reasoning still omits the result.

I wanted an independent check because the first generated example had the same value in both fields. Swapping them there would have looked right. We replayed distinct values all the way through the two replies, approval and alarm in SQLite. Reversing the helper arguments changed the text. Changing the outbox or the proposed separator invalidated the check.

Moving the comma from one field to another gave the same message while keeping two different pairs in storage. A complete equation can expose this possibility. The requirement that two pairs be distinguishable still belongs to the application.

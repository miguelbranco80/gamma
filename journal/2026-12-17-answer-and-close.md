# Which original handle closed on the reply?

17 December 2026

Two loans have identical codes. An answer arrives for B. The handler
closes A and retries B. The next answer closes B. All values agree and
both linear obligations are gone. We still need to know who answered
for whom.

[Review](../04-bench/parallel-replies/README.md#did-the-reply-close-the-handle-that-supplied-the-request)
now follows each constructor through moves, ordered requests and closes.
The first attempt at checking the result allowed a coordinated swap of
the two original labels on both the saved objects and the sends. It
preserved all the comparisons. The private build now ties each allocation
to the statement that made it, even on a shared source line. A changed
state or event at a close also breaks the check.

[Independent rules](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/parallel-replies/handle-matrix.mjs)
agreed on 1,536 situations and 4,248 choices across 128 variants with
equal values. In four variants, one handle always supplied a request
that got an answer but could close on the other handle's answer. The
[SQLite runs](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/parallel-replies/origins.test.mjs) checked 210
labelled paths, plus a path with 257 retries.

No new syntax or theorem was needed. This covers successful decisions
with unconditional moves and direct field sources. The field may change.
The application decides whether the two loans are interchangeable.

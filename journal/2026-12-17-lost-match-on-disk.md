# Does the worker reproduce the lost match?

17 December 2026

The shortest abstract path is often the wrong test script. In the
[128-program experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/parallel-replies/handle-matrix.mjs)
the queue graph identified 48 variants where a reply can close another
handle after a failure, despite an agreement for the same handle in
every clean ending. Only 16 shortest sequences worked with immediate
group claims and timeouts at their declared ages.

[Replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/batch-idle.mjs) now searches the remaining
time on each live request together with the original identities. All 32
remaining cases reached the same terminal state with the same lost match
by another route. Two fresh SQLite files have to agree, one using the
ordinary program and the other following references in a private build.
An altered claim and a changed close that only happens on real attempt
IDs broke the check.

The [recovery control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/parallel-replies/origins.test.mjs)
showed the limit. Two abandoned requests cause two swaps during one
restart. The first swap cannot be followed by an ordinary answer before
the second. An abstract path can still do that. The check stays open.
Let a timeout remove one outstanding write first and a new worker can
reproduce the single swap. No provider or physical crash was required.

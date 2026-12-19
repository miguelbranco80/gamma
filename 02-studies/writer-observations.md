# What did Writer promise each caller?

Comparative reading, 19 December 2026. This refers to the [pinned Pi study](https://github.com/miguelbranco80/sloppy-pi-proofs/blob/68a654d/03-experiments/01-writer-group-commit/report.md) and [the Pi source at `64dec65`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/writer.ts) that it examined. The incidents and test results below are historical. Nothing here asserts that a later Pi version has the same behavior.

A caller asks whether a change was saved. Storage, the live session and the caller's own promise can legitimately give three different answers. A fourth observer may care which later jobs were released. This distinction is central to interpreting the word “commit”.

## What can a concurrent history establish?

[Herlihy and Wing](https://www.cs.columbia.edu/~wing/publications/HerlihyWing90.pdf#page=7) compare a concurrent history to a legal sequential history preserving the order of non-overlapping operations. Pending invocations require care. There can be a legal way to complete one even though the caller never observed a reply. A sequential specification defines the allowed effects and responses. Merely calling an operation linearizable leaves the choice of that specification to its author.

[Izraelevitz, Mendes and Scott, definitions 3 and 4](https://www.cs.rochester.edu/u/scott/papers/2016_DISC_persistence.pdf#page=5) study full-system crashes and persistent memory. Their durable condition considers the history after removing crash markers. Their buffered variant permits some operations before a crash to be lost under an ordering condition. Both are statements about allowed histories of objects in that model.

[Tracking in Order to Recover](https://arxiv.org/pdf/1905.13600#page=3) treats the additional ability to tell whether a crashed operation took effect and recover its answer. This property is called **detectability**. A storage system can have a well-defined durable state and give a particular recovering caller too little information to identify its own action.

The hardware and failure models of those papers differ from a session making a remote call. Their distinctions carry over to the questions. For example, a durable object that exposes only the latest value `7` can hide whether Alice or Bob wrote that value. A durable log with an operation identifier and result can distinguish those histories.

## Two orderings in one Pi call

A [Pi part](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/writer.ts#L10-L28) has an admission index. A stored part carries writes. A held part updates the in-memory session. [The send path](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/writer.ts#L161-L191) filters the list before calling storage. The storage receipt index therefore addresses the stored subsequence. A read between commits can have a place in the session's outcome order without occupying either a storage slot or a Writer part.

| Admission order | Writer parts | Storage call |
| --- | --- | --- |
| Held edit H, read R, stored write S | H, S | S |
| Stored write S, held edit H | S, H | S |
| Stored write A, held edit H, stored write B | A, H, B | A, B |

The [failure rules in the pinned specification](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L6932-L6958) distinguish a refusal at a position from rejection of the enclosing storage call. They also distinguish publication errors and an earlier failure of the whole session. The first two cases below assume no competing failure or observer exception.

| Storage evidence | Durable | Publication and caller outcome |
| --- | --- | --- |
| A confirmed, B refused | A | A can publish and succeed. B receives its refusal. Later jobs are stopped |
| A confirmed, enclosing call rejects | A | A can publish and still receive the call error. Unstored members of that rejected call can also receive the call error |
| Another failure occurs before publication | Previously stored work remains durable | The live session can suppress publication. Reopening can expose the stored work |

The failure boundary for session jobs is expressed in the original order. Membership in the storage call is expressed in the filtered order. Substituting either index for the other would change a caller's answer.

## Four observations in the pinned investigation

The [experiment report, findings 1–4](https://github.com/miguelbranco80/sloppy-pi-proofs/blob/68a654d/03-experiments/01-writer-group-commit/report.md) separates two public reproductions from two host-level cases.

1. **Before a rejected write.** A held edit and an intervening read preceded a storage rejection with no receipts. The edit published but inherited the later error. The failure reached the read as well. [The rejection branch](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/writer.ts#L269-L275) treated the rejection as applying to a published part that had never been sent to storage.
2. **After a rejected write.** Storage acknowledged a write and then rejected. A later held edit published despite the stop expected by the study. Preserving the acknowledged write and suppressing the later edit are compatible requirements.
3. **An empty set of affected jobs.** A competing failure during asynchronous publication left no job to supply the boundary. [The host interface](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/writer.ts#L62-L66) requires a number. [Indexing the empty list](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/writer.ts#L284-L290) cannot supply one. The session's prior failure masked the symptom in that implementation.
4. **A failure after earlier success.** The exception path [uses the first part](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/writer.ts#L309-L321) even when a later publication fails after an earlier job has already completed. An outcome count alone would not distinguish the two boundary positions.

The report's independent specification passed the finite histories it explored. A model of the implementation and executions against the pinned code revealed the discrepancy. Those results answer different questions about different programs.

## Three meanings of Writer in Gamma's experiments

| Experiment | Order and evidence it retains | Question outside that scope |
| --- | --- | --- |
| [Earlier classifier](../03-designs/decision-core.md#what-classify-means) | One list of held edits, reads and writes with a final report. An explicit experimental rule assigns `StoredError` to confirmed writes under rejection | Exact Pi treatment of every unconfirmed member of the rejected call, independent publication failures and observable read values |
| [Arithmetic Writer](../04-bench/writer-module.md) | A restricted failure policy and the value of a read at its position | The more general fault protocol |
| [Payments Writer](../04-bench/exp4-payments/README.md#model-the-participants-together) | One or two ledger entries, two task continuations and per-entry evidence | An arbitrary session history with memory-only edits and intervening reads |

A single storage receipt for the first of two writes does not identify the outcome. A job's position, membership of the affected call, how the call ended, and the time of any other failure can all change what the caller observes.

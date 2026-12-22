# What did the task give its Writer?

17 December 2026

The bank can tell a task it has posted a payment. Next the task
hands a local Writer a payment and a posting. We want to know whether
that handoff can fail on a perfectly admissible reply. One successful
example cannot answer for every posting.

The [outgoing check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-a-reply-pass-and-still-produce-a-rejected-command)
now includes the subject of a local call. The compiler exports its
payload separately. Treating it as a remote write would invent a
timeout and an outbox row. A fresh SQLite run goes further and checks
the waiting caller, batch and first Writer request. Only the subject
has the general admission proof at the calling site.

The publisher asks a related question. Its indexer must compare the
observed revision with the base of the edit it is currently processing.
After an earlier edit finishes, that can be the second edit in the
batch. The [independent tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/followup-peer.test.mjs)
use different blobs and revisions, advance the queue and retry. A
weaker incoming rule or a narrower local subject can let a real
transaction fail.

In 55 programs the proof now covers 18 of 18 ordinary reply handlers
with directly guarded requests. The next count must include operations
whose only guard reads the queue. In particular, some Writers answer
one caller and issue a request for the next in the same decision.

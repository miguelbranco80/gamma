# 13 December 2026 — The key changed in storage

We want a pull request to tell a reviewer what is still safe after a change. We tried one small part of that idea. The [reservation experiment](../04-bench/proof-to-outbox.md) proves that a function preserves the payment key, runs the translated program, writes its decisions through SQLite and uses the observed rows in a handwritten TLA+ model.

Changing the amount inside the function failed verification. The more revealing change was in the adapter. After an acknowledgment was lost, the first payment had key 41 and the retry had key 42. The bank deduplicated both keys correctly. TLC found two postings. Removing the provider's deduplication assumption also produced two postings, this time with the same key.

I would want the CI report to separate what the function proved, what the test driver observed, which schedules TLC explored and which outside promises the result depends on. A list of green tools hides precisely the distinction that made the second error possible.

One more control mattered. Throwing away every reservation prevented any incorrect payment. It still violated the promise to pay in an uneventful run. A positive example belongs beside each prohibition.

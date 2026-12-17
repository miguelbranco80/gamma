# What if the program retries after expiry?

17 December 2026

The [ticket desk](../04-bench/automatic/handoff/README.md#how-many-attempts-can-leave-the-worker) keeps retrying every four milliseconds after a seat hold expires. Asking how many times it queues a hold missed the useful question. Only three distinct attempts can reach the adapter under the runner's usual deadline check and the stated clock conditions. The first request sets a cutoff twelve milliseconds ahead. The next attempts cannot arrive sooner than four and eight milliseconds. The fourth is already too late.

The [calculation](../compiler/bin/model/elapsed-counts.mjs) reuses the proof that every send has the original deadline and every path between sends costs some time. A source guard against late queues is unnecessary for this result. Changing a strict guard to allow equality permits four queues. The runner still admits only three.

Across 96 generated programs and 2,016 fresh SQLite schedules every integer count between zero and the computed maximum occurred. A separate run lost a worker after the first claim. The next worker still got two attempts through. Moving the interruption past the first provider record gave three.

Two controls matter. Rewinding only the clock read at dispatch defeated the limit even with ordered decision times. And a provider that stored two holds per invocation made six records on three handoffs. We can infer the limit on eligible attempts from code alone. Extending it to an adapter requires the worker and clock assumptions. Counting stored holds is a separate question.

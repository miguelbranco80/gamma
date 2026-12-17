# Can the running machine stop with both loans still open?

17 December 2026

Removing one retry in the returns example left the main automatic model at E0804. The smaller queue model found a path to First without a pending command. The next question was whether a real pump could ever follow it.

With equal three-second deadlines, both attempts timed out and the SQLite instance had no live requests, no active timer, no queued event and no possible caller. The new check reports a failed review. It keeps E0804 visible. A separate test gave the second request a shorter deadline. SQLite reached the same stop by answering the second one first. Claiming we had reproduced the exact model path would have been wrong.

A restart needs more care. With two claims left outstanding, a fresh worker may recover both in one pass. Using just the first crash tag can suggest the wrong final state. [The replay](../04-bench/parallel-replies/README.md#can-the-queue-really-drain-before-completion) now compares the full group with the committed decisions. An independent file-backed test confirmed that even two ignored crash replies can drain the queue.

When a stop is confirmed, the report gives the actual schedule and says whether the slots and reply tags agree with TLC. Altering a claim or replacing the input file removes the confirmation. A miss in the limited search still leaves the model path open.

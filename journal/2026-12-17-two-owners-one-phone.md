# Can a new attempt duplicate a live one?

17 December 2026

In the [cleanup trial](../04-bench/automatic/handoff/README.md#what-if-four-workers-recover-the-same-file), worker A saves a text and waits to return its answer. Worker B opens the same file with a different boot ID. It treats A's work as abandoned. With the original handler the board says **Check phone** despite a successful call. Change just the handler to retry and the second text arrives before A can even answer. The board then reports **Text sent**.

The [controlled test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/handoff/write-starts.test.mjs) also tries a shared boot ID. At two milliseconds B leaves A's work alone. At the three-millisecond lease boundary it sends the second message. A lease bounds a local wait. It says nothing about a recipient's progress.

With a single recovery owner, the edited handler saved 96 texts for 96 boards. [Four processes](../04-bench/automatic/handoff/owners.mjs) using distinct boot IDs saved 152 in one run and 224 in another. In the second run 79 boards had repeated messages. All 96 reported success. No attempt started twice. The counts depend on scheduling, so CI uses the controlled test.

These runs deliberately exceed the supported ownership rule for ordinary clients. The ticket service already takes an exclusive lock for cooperating processes. Independently, even one owner can lose a reply after a real crash. An exclusive owner cannot prevent a deliberate program retry.

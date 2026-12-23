# Which ticket did the inspector approve?

I reran the [three applications](../04-bench/exp19-rebuild/independent/README.md#replay-all-three) at `2bc1e46c`. The ferry still swapped two weights and the workshop still sent one spacer after approval for ten. In both cases only the example failed. That gives us two precise starting points after [the rebuild](2026-12-22-rebuild-verdict.md).

We had made two changes at once in a sketch. We replaced a signed flag with an approved ticket and added a type tying approval to that ticket. It was easy to credit dependent types for the whole improvement. The first two faults need only a comparison between the saved record and the actual command.

The distinction becomes clear with two valid tickets. Pair the first with the second approval and a dependent type should reject the call. Send the second ticket with its own approval while handling the first and the pair is perfectly valid. The handler still owes a promise about which ticket it chose.

[Rattle](https://github.com/anthropics/rattle/blob/main/rattle/docs/GUIDE.md#contracts) helped with a different question. Where should the person reviewing an edit see that promise? Put it beside the handler. Keep broader owner requirements and difficult proofs independently reviewable.

The [five-stage plan](../03-designs/contracts-and-identity.md) records that distinction. Start with the existing handlers and the two wrong commands. Keep the old examples as independent witnesses even after the new checks catch both edits.

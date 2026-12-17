# Can a record rewrite change an error?

17 December 2026

An independent review of the comparison work found a difference visible to callers. A handler used a stored label in one version. The second version rebuilt a label from equal fields in a different order. Both ran the same enforcement rule. With parcel number zero both threw a refinement error, left the parcel locked and committed no outgoing commands.

Yet the messages differed. The [runtime](../runtime/src/types.ts) used JavaScript’s default JSON encoding of the rejected value. Property insertion order leaked into the string. The same mistake can occur on nested records or two copies of one record inside a list.

The message now orders record fields consistently while preserving the order of lists. The exception carries the original rejected value. I chose to keep the change local to the diagnostic. An adapter that hashes its own serialization still has to choose a stable encoding.

Run `npm --workspace @gamma/runtime run check:ts` and `npm --workspace @gamma/runtime test`. All 82 tests passed, including [the nested record, shared value and reordered list](../runtime/tests/protocol.test.ts). The separate handler comparison also reproduced the original failure using the real SQLite runner before checking the two messages again.

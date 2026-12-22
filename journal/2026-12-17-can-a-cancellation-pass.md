# Can a cancellation pass its own guards?

17 December 2026

Payout can hear that the budget check failed while compliance is
still running. That can trigger a cancellation. The existing
evidence describes what the handler queues on a successful commit.
It would be circular to assume the commit when asking whether a
guard could prevent it.

The [new proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/followup-proof.mjs) starts
with a matching reply that passed admission. It requires the
arguments to evaluate. It then asks whether any active command
can have an invalid payload or fail a request guard. A saved check
ID used in the proof must remain linked to the launch values across
every way back to this state. For a group of commands, one
unguarded sibling can still fail a type check.

Both Payout handlers passed. Tightening one cancellation rule to
exclude a [rare request](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/followup-admission.test.mjs)
left the ordinary successful example intact. The proof for that
handler disappeared. SQLite rolled the step back for that request.
The sibling's proof stood.

The [dispatch audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/remote-audit.mjs) found
18 ordinary reply handlers issuing guarded requests. All 12
standalone cases passed. Six local cases need the peer and its
assignment. A passing request can still be rolled back for another
reason or never reach the provider.

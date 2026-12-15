# After the negative lookup

The [resumable payout](../04-bench/exp2-payout/intro/review.gamma) now passes
the same outcome rule that refused its quiet state at `a71e7f7`. No syntax
change was needed. The [sampler](../compiler/bin/model/outcome-client.mjs)
replays a prefix on SQLite, looks for live work and, if there is none,
tries every handled external input. It must be able to construct each
without guessing a payload. An active handler racing a pending request, a
deferred input or an active timer after setup stops this exploration.

The [model](../compiler/bin/model/Outcome.tla.in) now allows a delayed debit
to arrive on either side of the input. I kept the six checks and strengthened
`DeclaredResult`. An idle client exposing a result must expose an authorized
unresolved value. It cannot claim success while it waits. The two orders
produced 42 states in the outcome model. A second operator action with a
wrong ID failed the lookup check and the trace named the offending handler.

That still leaves a policy decision. An owner who permits a terminal handoff
and one who insists on a way back can both authorize exactly the same debit.
Removing the handler can preserve every safety property about the calls that
remain. Recovery needs its own evidence, including what happens if the first
read returns no receipt and the caller asks again.

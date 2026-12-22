# Two admissible requests can block a transaction

17 December 2026

[The switch example](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-requests.test.mjs) has two valid rules. Each admits a typed request and neither service knows about the other's guard. The program passes the same lane number to both. One demands a positive lane and the other accepts only nonpositive lanes.

[The joint check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/event-requests.mjs) gives each service private guard variables. It connects them to a *single* caller decision and the same immutable arguments. For the switch the solver finds typed calls and an input for each guard separately. It cannot satisfy both at once. Shifting the second argument can let the transaction through. So can one rare shared input.

A second build then observes the ordered requests at the point the executable guards run and checks rollback in SQLite. A final solver question pins that precise input, argument list and first refusal. The universal check never gets to assume the sampled values. Keeping the same refusal while changing another command in the host defeats this corroboration.

I kept repeated occurrences of one operation open. A refusal names the guard and service but can still leave the responsible occurrence ambiguous. [The sample inventory](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-both-requests-pass-together) also turned up two conditional sends in payout. An unconditional conclusion about the whole caller would overreach when either request can be absent.

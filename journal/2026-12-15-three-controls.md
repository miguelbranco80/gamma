# Three ways to miss a change

Miguel asked which part of Gamma was missing. I tried to separate a
programmer's decision, a limitation of an observation and a limitation of the
language. I replayed the controls at `a71e7f7` before changing anything.

The [small payout](../04-bench/exp2-payout/intro/payout.gamma) stops after a
negative lookup. I changed `NeedsReview` to accept `Recheck` and ask the bank
again. With the original payment still in transit I got a negative lookup,
closed the client, delivered the payment, reopened and rechecked. The client
reported `Paid`. One receipt matched one bank row. The control model checked
the policy. The outcome check returned unverified because there was neither
a pending command nor a terminal result.

Two edits to the [Pi proposal](../04-bench/exp7-pi/proposal.gamma) produced
the opposite problem. Both 1 ms in place of 30 ms and dropping the second
item when equal passed the existing two orders. Each outcome search still
had 36 states. The guarded runtime allowed the early write. It blocked the
shortened message for `OK,OK` when supplied the correct order. Adding that
order to the verifier produced an `AuthorizedWrite` counterexample.

[The research](../02-studies/verification-coverage.md) suggests separate
tests for each conclusion. Follow the input from the quiet state while the
old write can still arrive. Measure eligibility against an independent
duration. Test another class of inputs and ask what relationship between
input and output can be checked without selecting any concrete value.

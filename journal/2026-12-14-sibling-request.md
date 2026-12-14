# One reply came back

A budget check passed five seconds after submission. The compliance check was still running. In the [payout](../04-bench/exp2-payout/payout.gamma), I changed a single `stay` to `enter`. Ownership still balanced. The state was still called `Checking`. An eventual timeout gave the model a way out.

The data in SQLite was more revealing. Both programs kept the compliance handle. The original kept the request dispatched and the deadline at 30 seconds. The edit cancelled the request, moved the deadline to 35 seconds and rejected the real compliance response.

The [earlier experiment](../04-bench/payout-translation.md#two-kinds-of-green-tlc-result) needed a separate TLA+ invariant to catch this. Gamma can now say `holds(Checking.compliance) ==> pending(Checks.run_compliance)`. The counterexample is just initialization and the budget reply. The failure points at the exact branch that re-entered the state. I also reversed the reply order and repeated both cases when draining cancellations. All four changed programs type checked. All four failed their respective contracts.

One more change issued an unnecessary second budget request after closing that handle. Only the reverse implication caught it. That gives the [regression](../04-bench/exp2-payout/README.md#keeping-the-other-check-alive) a reason to keep both directions. These rules check presence. A request naming the wrong person or amount is a separate question.

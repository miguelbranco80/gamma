# Thirty milliseconds

A 1 ms edit of the Pi delay still passes the policy that requires an approval followed by a handled timer. It should pass that policy. Neither event mentions a duration. We needed an independent source for the number, and a place to check it.

The [owner's setup](../04-bench/exp7-pi/proposal.outcomes.json) already says which timer to wait for. It now optionally says how long that timer should be set for. The [sampler](../compiler/bin/model/outcome-client.mjs) reads the due time from SQLite before advancing its clock. Changing 30 to 1, 29 or 31 ms produces a concrete discrepancy. This works with the same program syntax and the same control formula.

The [last control](../04-bench/outcomes.test.mjs) takes a different route for one identifier absent from the examples. Both routes arm a timer named `Elapsed`. With two declarations of 30 ms the check succeeds. Changing just the unvisited one to 9 ms gives `unverified` and a source line. The compiler can establish what every declaration says even where it has no concrete execution.

[Timed tests](../02-studies/verification-coverage.md#when-an-action-becomes-eligible) distinguish when a timer is first eligible from when the host delivers it. This check concerns scheduling. No punctuality assumption is needed.

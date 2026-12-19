# Can the schedule explain an actual run?

19 December 2026

A real run can miss a particular TLC loop for two different reasons. The selected observations may be impossible together. Or the model may lack the behavior we just observed. Repeating the same inputs in SQLite settles neither question on its own.

In the [box office](../04-bench/automatic/handoff/browse.gamma), a retry queued a request at 16 ms. The dispatch cutoff had arrived. The runner committed the command, then committed its expiry in the same pump. The state after both commits hid the request. A second program hit its first disagreement at 12 ms.

The [reader](../compiler/bin/core/history.mjs) now follows the entire observed prefix. It remembers which issued request occupies each slot and compares the actual timer, issue order, pending work, queue size and selected properties at each commit. Several unobserved host steps may fit. We keep all compatible positions until the next decision.

Both experiments found a different path through the model for the observed commits. Both still failed the requested termination check. [Eight changes](../04-bench/automatic/core-pump.test.mjs) to the history or model broke correspondence, including using the wrong attempt in the last automatic commit. This is useful evidence for those recorded observations. A new schedule, a different payload or a second store can still reveal a missing behavior.

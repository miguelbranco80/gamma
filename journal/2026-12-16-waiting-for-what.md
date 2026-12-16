# What is the program waiting for?

16 December 2026

A programmer can now [inspect a machine](../compiler/README.md#inspecting-an-implementation) before writing any assertions. The first question I tried was whether a terminal state could be reached from each snapshot. Every one of the 22 [bare programs](../04-bench/automatic/README.md) had such a route. It would have been easy to stop there. Thirteen of them can keep doing work or waiting for an answer forever, even after people stop sending new events.

The useful distinction is between the same request sitting unanswered and an endless succession of different attempts. In the two payment tasks and the publisher, there is a path where a local worker simply never answers. With a remote timeout, a reply can arrive on every attempt while the business operation makes no progress. With a human approval, waiting can be the whole point.

The report keeps a prefix and a repeating sequence. Restricting the loop to no new callers must preserve the original environment's obligations. Two events with identical end states can have different consequences for fairness. The [small graph tests](../compiler/src/verify/coverage/automatic/graph/tests.rs) enumerate that distinction independently.

A separate discrepancy turned up while checking examples. SQLite can dispatch a command created on the way into a terminal state, even though the model freezes the outbox there. A pending request at termination needs a direct rule.

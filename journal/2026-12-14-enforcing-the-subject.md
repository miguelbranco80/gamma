# The request, the answer and the model

We tried the [wrong cancellation](2026-12-14-wrong-cancellation.md) again after adding [exchange rules](../QUICKSTART.md#enforcing-an-exchange). The code still type-checks. A request ID and a job ID are valid strings. The executable now stops inside the transition that tried to enqueue the wrong command. The original state and both outstanding requests survive rollback.

A second change sent 1 to compliance for an order of 100. No instance was created. Adding zero to the original amount worked. I then changed a stored compliance cancellation to use the budget job. The same rule rejected it during reopening. These are separate [CLI controls](../04-bench/verify-cli.test.mjs). The earlier recipient test still checks what the other side sees.

A smaller drain program makes the division of labor visible. The model checks three temporal and safety claims even with a wrong destination. The running program refuses that destination. CI must identify the rule as an executable check. Listing it among the three TLC properties would overstate what the model can see.

This leaves two opportunities to be wrong. A transition can omit work, in which case a rule on that operation never runs. A recipient can also accept the right request and return a convincing falsehood. Those need different experiments.

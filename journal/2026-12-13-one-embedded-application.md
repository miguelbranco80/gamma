# One embedded application

13 December 2026

We had two questions on the table. Can ordinary functions, tasks and machines work together naturally? Can an existing application adopt Gamma for the code where mistakes are most expensive? We chose [one study](../03-designs/composition-and-embedding.md) for both because a caller crosses both boundaries in the same request.

The [last experiments](../04-bench/decision-core.md) gave us two separate graphs. The payout model could record a bank success. Writer could attribute a partial storage result to the right batch. Neither said what a TypeScript caller should hear if the bank had already paid and Writer had yet to confirm the ledger entry.

That moment is a useful starting point. Restart the host there. Let the caller retry through the previous client and another payment complete first. Ask which component still owns the ledger write, what the caller can observe and what prevents another bank posting.

We will start by reading the proposed Gamma application alongside its TypeScript integration. The current prototype gives us a working host to compare against. How much responsibility leaks into ordinary host code will influence whether a new language is worth building.

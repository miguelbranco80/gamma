# One program, several questions

19 December 2026

We have been using “verification” for several things. A proof that a transaction is atomic, a search for a sixth payment request, and an audit of bank debits have different subjects. A review that collapses them into one result can look more reassuring as it gets less useful.

The [new design](../03-designs/verification-core/README.md) keeps the executable state machine. It puts the runtime's allowed choices in one place and gives each question a view of the same histories. The aim is to remove duplicated interpretations of programs while preserving independent evidence about what the program should do.

Payout supplies a particularly cheap test. The program already has a policy asking for at most five requests and an example that reaches five. If an author has to write a second retry algorithm to establish that, the tool has failed at its job. If the tool silently equates a field with the history of requests, it can certify the wrong thing.

Writer adds a different test. Sender, ticket, stored entry and evidence have separate identities. One route through the queue can be correct even if the evidence on it belongs to another entry.

I would change the verifier before asking either author for a richer type annotation. The open question is whether the same argument survives composition, recovery and migration.

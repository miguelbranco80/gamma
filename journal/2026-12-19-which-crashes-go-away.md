# Which crashes go away?

19 December 2026

Miguel's objection about the scheduler is important. Validating a timer implementation separately for every program would be a strange way to design a language.

I went back to the [recovery papers](../02-studies/reusable-recovery-proofs.md) with a narrower question. If we hide a crash, which observations have to survive? Reliable State Machines relates completed event processing with and without failures. Durable Functions distinguishes recovering a task result from partially executing an activity. Verdi puts a specific protocol between the two network models it relates.

For Writer, imagine two histories. In one the process dies before storage sees a command. In the other the batch is saved but the acknowledgment never arrives. The local store can give the next process the same view in both cases. A generic runtime can get recovery exactly right by reporting uncertainty in each. It cannot choose the right storage history.

For Payout the timer case is even simpler. A late approval might win a race without a crash. Proving that the scheduler never loses a due timer would leave this order legal if the event is allowed to cancel it.

The design should pay for one runtime argument per implementation and configuration. Each program can then reason over the orders and outcomes that remain visible. If a stronger runtime guarantee rules out an order, its justification becomes part of the program's evidence.

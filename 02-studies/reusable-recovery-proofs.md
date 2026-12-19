# When can we forget a crash?

Comparative reading, 19 December 2026. [Protocols, recovery and progress](protocols-recovery-and-progress.md) follows resources through a crash. Here the question is which **histories** a different layer is allowed to forget.

Suppose a worker records an instruction to write a batch, starts work, then disappears. Three observers can truthfully give three different accounts.

| Observer | Before the restart | After one recovery step |
| --- | --- | --- |
| Local database | Instruction committed, result absent | Outcome reported as uncertain |
| Storage service | Batch committed once | Same batch still present |
| Waiting caller | No reply | Still no reply |

Replace the middle row by “never received the write”. The other rows can stay identical. A proof that recovery preserves both local rows is compatible with either storage history. Adding a second local database reader leaves the ambiguity intact.

## What the abstraction hides

**Reliable State Machines.** Mukherjee et al. state a condition about volatile state in [Property 3.2 and Theorem 3.3](https://drops.dagstuhl.de/storage/00lipics/lipics-vol134-ecoop2019/LIPIcs.ECOOP.2019.18/LIPIcs.ECOOP.2019.18.pdf#page=11). Changing volatile fields at the start of a completed local computation must allow a matching computation with the same relevant result. The failure transparency theorem constructs an execution without resets matching observable traces for the specified event processing. It does not require that a retry take the same wall-clock time. The networking boundary matters. Messages to the environment pass through an outbox and user-supplied plug-ins. The article treats those separately from delivery among machines.

**Durable Functions.** In [Theorem 5.3](https://angelhof.github.io/files/papers/durable-functions-2021-oopsla.pdf#page=21) the higher-level model can simulate the compute-storage model. Each concrete behavior has a matching abstract behavior after hiding commit messages. The paper states the relation and direction explicitly. Its [account of activities](https://angelhof.github.io/files/papers/durable-functions-2021-oopsla.pdf#page=7) allows a partially executed activity to be retried. Recovering a recorded task result and counting physical invocations of an activity are different observations.

**Verdi.** The sequence-numbering example in [the Verdi paper, Figure 10 and accompanying proof](https://homes.cs.washington.edu/~ztatlock/pubs/verdi-wilcox-pldi15.pdf#page=7) wraps a system, changes the network model, and relates its traces to the original system. A duplicate packet can become a step with no effect on the inner system. The correspondence uses particular sender and receiver state. Merely having a sequence number on a packet does not establish it.

**Perennial.** In [concurrent recovery refinement and Figure 6](https://6826.csail.mit.edu/2019/papers/perennial.pdf) the abstract accounting can place a write before an abstract crash even when recovery does some of the work. The observable inputs and outputs constrain where that write can be placed. The proof includes the recovery procedure. Changing that procedure or publishing a new intermediate observation can invalidate the correspondence.

These results have a common form. For every lower-level execution in scope, find an allowed higher-level execution with the required observations. The quantified objects differ. They include an event processing run, a compute-store execution, a transformed network history and a sequence of code and recovery steps. None of those objects is automatically a trace of debits at an independent bank.

## What makes an old reply safe to reuse?

Lee et al. split the problem in [RIFL, section 3](https://web.stanford.edu/~ouster/cgi-bin/papers/rifl.pdf#page=3). A unique operation identifier is one part. The record of completion must survive together with the effect. Later retries must find the record even after migration. Reclaiming the record requires a reason that an old request cannot execute again. Their protocol makes specific choices about client identities, sequence numbers and leases.

Apply each condition to the two histories above.

1. A second write carrying the same identifier can refer to the first operation.
2. Atomic recording at storage prevents a completed write from having no corresponding result there.
3. A retry reaching a new owner still needs the old record or an equivalent decision.
4. After reclamation, the receiver needs grounds to reject an old request that was already travelling.

A sender that stops issuing new requests after six days establishes a fact about its own future actions. It says nothing by itself about how long the last packet can remain in transit.

## What stops infinite delay?

[IronFleet](https://www.microsoft.com/en-us/research/publication/ironfleet-proving-practical-distributed-systems-correct/) combines refinement across abstraction levels with reasoning about the imperative implementation. It treats safety and liveness as distinct proof tasks. A simple reason is that every finite prefix of “do nothing useful forever” can be compatible with eventual service.

The [Anvil controller model, discussion of assumptions](https://www.usenix.org/system/files/osdi24-sun-xudong.pdf#page=9) permits arbitrarily many faults before an action disables each modeled fault class. Weak fairness of those disabling actions is part of the progress argument. It also spells out assumptions about interfering controllers. A scheduler can serve every runnable controller fairly while other actors keep invalidating one controller's updates.

Take a timer with deadline 10. The clock reaches 11. A scheduling rule that allows firing from 10 onward can permit an external event at 11 to remove the timer. Weak fairness of firing does not exclude this prefix. The action ceased to be enabled. Even if it stays enabled, eventual service alone supplies no upper bound on lateness. [Gamma's current runner](../runtime/README.md#reading-after-a-timer-is-due) gives a concrete example of this distinction.

## What can a test establish independently?

[P](https://www.microsoft.com/en-us/research/publication/p-safe-asynchronous-event-driven-programming/) gives interacting event-driven programs an executable and model-checkable form. [CHESS](https://www.microsoft.com/en-us/research/publication/chess-a-systematic-testing-tool-for-concurrent-software/) controls schedules of actual concurrent programs, making discovered schedules repeatable. Each technique has a different answer to “what code executed?” and “what choices were explored?”.

[Cirstea, Kuppe, Loillier and Merz](https://arxiv.org/pdf/2404.16075) constrain a TLA+ specification with recorded observations. An accepting result means that some specification execution accounts for those observations. It cannot choose between two histories identical on every recorded field. Extra observations can reduce ambiguity, at a cost in logging, matching and state space.

[Lamport and Merz](https://lamport.azurewebsites.net/pubs/auxiliary.pdf) give conditions for extending a specification with additional variables without changing its behaviors when those variables are hidden. A history variable updated on every issued command can distinguish a retry from a fresh call. A history variable whose fixed-size buffer disables the next command when full can eliminate the very violation it was intended to find.

A useful audit question for any such result is whether the two storage histories at the start of this note still look alike. If they do, a successful check may be very strong evidence about recovery and still leave the number of actual writes open.

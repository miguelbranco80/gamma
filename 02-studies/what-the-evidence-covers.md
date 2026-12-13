# Which safety claims does the evidence support?

Research review, 13 December 2026. These are reports from the cited sources. The units of evidence differ. A theorem describes the executions admitted by a model. A bug count describes one project. A controlled study can compare participants under its assigned conditions. They cannot be combined into a ranking of languages.

## Who handles a surprising event?

In a USB hub driver, removing a device can coincide with a response from a different component. A programmer reading only the expected sequence may overlook that combination. [Desai et al., *P*, p. 10](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/pldi212_desai.pdf) report that state exploration helped the team fix over 300 bugs. Most involved events arriving where the designers had not expected them. The team also modeled the environment, constrained its behavior and explored millions of states. The comparison cannot isolate the effect of writing a state declaration from exploring schedules and checking event handling.

A handler for every event still permits a handler to send a wrong value. This distinction matters even with full coverage of the control graph.

## What survives a crash?

[Mukherjee et al., *Reliable State Machines*, §3, Theorem 3.3](https://drops.dagstuhl.de/storage/00lipics/lipics-vol134-ecoop2019/LIPIcs.ECOOP.2019.18/LIPIcs.ECOOP.2019.18.pdf) give a failure transparency result. The runtime coordinates consumption of an input, persistent updates and outgoing messages. Volatile fields lost on restart must not influence the durable result. A handler that decides which account to credit from an unrecoverable cache violates the premise. Giving that handler a name does nothing to repair it.

[Burckhardt et al., *Durable Functions*, §§4.5–6](https://angelhof.github.io/files/papers/durable-functions-2021-oopsla.pdf) expose asynchronous orchestration to programmers and reconstruct progress using execution history. Theorem 6.4 relates two execution models by matching their behavior in both directions. External calls are outside that equivalence and can be repeated. Together these papers separate three questions. What code does the programmer write? What information can recovery reconstruct? How many times can the outside world observe an effect?

## Who owes cleanup?

[The Java Resource Leak Checker, §§2–3 and 7](https://kelloggm.github.io/martinjkellogg.com/papers/resource-leak-sttt2025.pdf) attaches required method calls to resources and tracks responsibility across transfers. The authors classified 49 of 170 warnings as real leaks. This is precision among warnings. It gives no count of all leaks the analysis missed. The resource type, ownership annotations and assumptions about exceptional paths delimit the guarantee. Calling a cancellation method and receiving confirmation that a specific remote job stopped are separate observations.

The [Obsidian user study, §§8 and 10](https://arxiv.org/pdf/2003.12209) compared two languages. Seven of ten Obsidian participants completed the auction correctly versus two of ten using Solidity. In the harder casino task, all four Obsidian participants who produced compiling solutions misused the explicit escape for relinquishing ownership. The study has small groups and changes multiple language features at once. Both the ordinary path and the way programmers get past an inconvenient check affected results.

## Can ordinary functions have history-dependent guarantees?

[Zhou et al., *A HAT Trick*, §§4–6](https://www.cs.purdue.edu/homes/bendy/papers/HATs/marple.pdf) use symbolic automata to express which sequences of library calls are allowed before and after an operation. Their tool Marple checks OCaml implementations of abstract data types. A representation invariant can depend on earlier calls even when the function itself uses ordinary control flow. Theorem 4.8 assumes that the primitive operations meet their specifications. A dishonest primitive or a faulty database adapter lies outside this result. The study does not establish eventual recovery of a crashed service.

## Which part of a verified service failed?

[DaisyNFS, §§5–7 and §9.3, Figure 15](https://pdos.csail.mit.edu/papers/daisy-nfs%3Aosdi22.pdf) separates the reasoning about concurrency and crash recovery in a transactional layer from sequential proofs of file operations in Dafny. Protocol tests exposed 11 problems. Six were attributed to unverified code, three to specifications and two to behavior omitted by the RFC. In one case a Dafny parameter type silently required a bounded inode number. The Go caller could supply a value outside that range. Moving the check to where the value entered the verified code repaired the assumption.

That example separates a proof that *all admitted inputs* work from evidence that *every actual caller* supplies an admitted input. The transaction covers local file operations. A remote provider with its own commit point would introduce a separate premise.

## Do guarantees survive agent edits?

Two recent preprints operationalize different parts of that question.

- [SWE-CI, §§3–4](https://arxiv.org/pdf/2603.03823) follows previously passing tests across repeated edits toward a reference version. A regression can be observed even if it is repaired by the last round. A missing test for a business rule leaves the metric silent about that rule.
- [Multi-step SWE, §§2–3](https://arxiv.org/pdf/2611.07166) carries the agent's own implementation into successive requests over 5–15 steps. The next task inherits design decisions and mistakes. Starting each request from a reference solution measures a different capability.

Neither study holds the runtime, task, enforcement mechanisms and authoring style fixed while varying one Gamma design choice. Neither measures a live upgrade with previously accepted payouts still outstanding. They provide methods for studying cumulative change. They supply no estimate of a Gamma advantage.

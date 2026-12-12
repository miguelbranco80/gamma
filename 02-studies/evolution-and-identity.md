# What survives a software update?

A workflow starts on Monday, its code changes on Tuesday, and an external service replies on Wednesday. Which version owns the reply? Which request did the service fulfill? Which facts would establish that the client received what was promised?

These questions have separate research histories. This is a selective reading of papers and implementation documentation. It cannot establish novelty. The examples in the last section are deductions from the cited mechanisms. No third-party runtime was benchmarked.

## 1. What makes a running instance eligible to move?

| Work | Unit of reasoning | What it establishes and where it stops |
|---|---|---|
| van der Aalst and Basten, [Inheritance of workflows](https://pure.tue.nl/ws/portalfiles/portal/2135415/542572.pdf) | Relation between workflow definitions | Their inheritance relations use branching bisimilarity with selected tasks blocked or hidden. Restricted transformations support transferring instances without skipping or repeating work. Which tasks can be hidden is part of the semantics. |
| Rinderle, Reichert and Dadam, [Correctness criteria for dynamic changes in workflow systems](https://dbis.eprints.uni-ulm.de/166/1/RRD04a.pdf), criteria 6–7 | History of one running instance | A new definition may admit some old instances and exclude others. Full history replay can reject changes to loops because of completed iterations. ADEPT uses a reduced history for its loop criterion. That reduction concerns workflow compliance. It says nothing about when an external service can discard a receipt. |
| Neamtiu et al., [Contextual Effects](https://www.cs.ucr.edu/~neamtiu/pubs/popl08neamtiu.pdf) | Effects before and after an update point | The analysis constrains updates so designated transactions appear to execute at one version. It depends on the chosen transaction boundaries. One local transaction may cover only a fraction of a client interaction. |
| Hayden et al., [Specifying and Verifying the Correctness of Dynamic Software Updates](https://www.cs.tufts.edu/~jfoster/papers/vstte12.pdf), §§2–4 | Client interaction across an update | The authors merge two versions with a state transformer and update points. Client-oriented specifications distinguish unchanged guarantees, behavior introduced after updating, and equivalent behavior through an interface translation. They report verification of small examples and symbolic exploration of Redis updates. The latter is bounded evidence. |

These criteria answer different questions. A new workflow may have a path that explains everything done so far and still reset a promised deadline. Conversely, changing an internal task graph can make the old history impossible to reproduce verbatim even when a client would accept every future outcome.

### Two deployed alternatives

[Camunda 8 process instance migration](https://docs.camunda.io/docs/8.8/components/concepts/process-instance-migration/) maps active elements and event subscriptions. In its timer example, mapping the catch event retains the original timer. Omitting that mapping closes the subscription and creates a new one. An active job can keep its old job type after its task moves. A valid migration plan can therefore express either preservation or reset. The business requirement determines which is correct.

[Temporal Worker Versioning](https://docs.temporal.io/production-deployment/worker-deployments/worker-versioning) separates pinned executions from those that follow a rollout. Pinning allows an execution to finish on one deployment version. Automatic upgrades require replay-compatible code, potentially with patching. Pinning trades migration work for keeping an old implementation available. It may be inappropriate when a defect must be fixed in already-running executions.

## 2. What does an identity identify?

| Relation | Example | Evidence |
|---|---|---|
| Ownership | A handle remains available until consumed | A linear type discipline can check use along branches. |
| Object identity | The operation concerns handle A rather than sibling B | [Vault's adoption and focus](https://research.microsoft.com/~maf/Papers/pldi02.pdf) uses static keys for tracked objects. Its aliasing rules govern in-memory references. A key in that proof has no automatic correspondence to a serialized job ID. |
| Value relationship | The sent amount equals the authorized amount | [Flux](https://arxiv.org/abs/2207.04034) combines immutable logical indices with Rust ownership and strong updates. A useful equality depends on what the specification recorded at authorization time. |
| Logical operation | A retry refers to the original mutation | [RIFL](https://web.stanford.edu/~ouster/cgi-bin/papers/rifl.pdf), §3, combines unique RPC identities with durable completion records, locating them after object movement and reclaiming them through acknowledgments and leases. The server records the result atomically with the mutation. The guarantee assumes reliable metadata storage and a surviving client identity. |
| Request meaning | The caller reuses a key with different arguments | [Amazon's idempotent API design](https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/) describes rejecting inconsistent parameters. [Stripe API v1](https://docs.stripe.com/api/idempotent_requests) compares parameters while a key is retained. A request after removal can execute afresh. The retention interval is a provider-specific contract. |

[Mukherjee et al., Reliable State Machines](https://drops.dagstuhl.de/entities/document/10.4230/LIPIcs.ECOOP.2019.18), §3, relate observable executions under failure to failure-free executions subject to restrictions including noninterference from volatile state. A caller that durably records an outgoing request has evidence of local intent. The independent provider's completion record is the evidence that decides whether the effect happened. After a lost response, the two records can disagree about what is known.

## 3. Who checks the specification?

- **Observers.** [P monitors](https://p-org.github.io/P/manual/monitors/) consume selected events and can keep their own state. A monitor can track an outstanding request and mark the wait as a hot state. Event selection determines whether a bad execution is even distinguishable. A monitor watching only successful completions sees no initial obligation when a request disappears.
- **Progress.** [Schneider's execution-monitor model](https://www.cs.cornell.edu/fbs/publications/EnfSecPols.pdf) characterizes limits on enforcing policies by observing and halting executions. A duplicate settlement has a finite witness. An unfinished finite prefix generally cannot disprove eventual settlement. A deadline or a specified finite response schedule gives a different, testable claim.
- **Conformance.** [Cirstea et al., Validating Traces of Distributed Programs Against TLA+ Specifications](https://arxiv.org/abs/2404.16075) use constrained model checking with partially recorded variables. A match establishes that the recorded observations admit a model execution. Two behaviors can project to the same observations. [Abadi and Lamport](https://lamport.azurewebsites.net/pubs/abadi-existence.pdf) explain how auxiliary history or prophecy variables can help construct refinement mappings. An auxiliary variable in a proof does not recover missing data from a deployed database.
- **Specification quality.** [IronSpec](https://www.usenix.org/conference/osdi24/presentation/goldweber) combines sanity checks, proofs that exercise specifications and mutation of the specifications themselves. [VerifyThisBench](https://www.microsoft.com/en-us/research/publication/verifythisbench-joint-evaluation-of-code-specifications-and-proofs/) separately evaluates whether generated specifications and verified solutions capture the intended task. Its tasks concern joint synthesis. Its results do not measure maintenance over successive deployments.

## 4. Three separating examples

1. **Same control state, different histories.** Two requests are both waiting for a provider. One was never dispatched. The other was dispatched and its reply was lost. Retrying can be harmless in the first history and duplicate work in the second. A state tag alone cannot settle the choice.
2. **Same key, different intent.** Two independent instances submit the same key for amounts 100 and 250. A provider that checks only the key can return the first receipt twice. Exactly one external mutation and two apparently successful clients are compatible with one incorrect result.
3. **Same specification, different evidence.** A system that rejects everything can satisfy a rule prohibiting unauthorized success. A successful control case rules out that particular implementation. It still leaves open whether all eligible requests progress under the stated assumptions.

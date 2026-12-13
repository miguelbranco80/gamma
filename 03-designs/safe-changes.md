# What helps people write safe code?

**Research conclusion, 13 December 2026.** Keep Gamma as an experiment in checking changes. Keep explicit states where a program can be interrupted with work outstanding. Give ordinary functions and modules the first chance to enforce everything else. I would pause the choice of a new language, including a full dependent-type rebuild.

The strongest result for Gamma so far is specific. It can reject a change that loses an existing obligation in code where exhaustive TypeScript accepts every branch. The strongest result against the present design is just as specific. **An implementation can use every handle correctly and still pay 100 after compliance checked 1.** [Two separate edits demonstrated this](../04-bench/safety-attribution.md). One was in the application, the other in storage. Both passed all 20 payout tests.

## How we got here

The [starting question](../journal/2026-12-10-starting-point.md) concerns software that stays correct through cheap, repeated edits. The Pi failures made durable code a demanding place to start. A program could settle an edit once and still assign it another edit's failure. A host could go to sleep while recovery work remained.

The [first control-flow decision](../journal/2026-12-10-execution-models-bet1-vs-bet2.md) solved a specific design conflict. An atomic handler cannot both finish its transaction and remain blocked inside it waiting for an external result. Saving what it needs and resuming on a reply gave us a place to examine crashes, cancellation and migration. That is still a good reason to expose durable state to reviewers.

Three different claims followed.

| Claim | Judgment |
|---|---|
| The program must retain enough information to resume outstanding work correctly. | Yes for these workloads. A stored state, a checkpoint or replayable history can provide it. |
| A human should always have to write the program as explicit states. | Unsettled even for payout. The [TypeScript reducer](../04-bench/exp2-payout/ts-baseline/payout-flow.ts#L213) and [Gamma program](../04-bench/exp2-payout/payout.gamma#L126) both do this. We never varied it. |
| Making all code use that form makes software safer. | No evidence here. In the amount example the entire error fits in the argument to one function call. All control decisions can be identical. |

The [research review](../02-studies/what-the-evidence-covers.md) gives a more precise dividing line. P found many unexpected event orders in a driver. Durable Functions gives a recovery model to direct-style code. Marple checks histories of calls made by ordinary functions. DaisyNFS shows how even verified operations can rely on false assumptions about their callers. Each result depends on what the system observes and enforces.

## Follow one promise from input to effect

For this experiment, before money can be sent, **budget, compliance and the approver must all have accepted the very request and amount reaching the bank**. That policy must come from someone authorized to decide it. A compiler cannot infer it from names like `Pass`.

What would make an accidental change hard to write?

1. **Enter the amount once.** A small module validates the incoming number and records the request and amount together. Give the rest of the application operations like “check this request” and “retry this payment” with no separate amount to mistype. Keep the code that constructs the actual service calls small enough to review. This removes a choice from the caller. It moves responsibility into that module.
2. **Keep evidence of what passed.** Starting a check creates a tracked job. Each successful response belongs to one job for one request. Require both successes before payment authority can be issued. A missing job, a pending one and a successful one mean different things. A rule about using every created job once still allows a programmer to skip creating one.
3. **Protect the only route to the bank.** Ordinary application modules should have no raw payment adapter or generic escape to enqueue a bank command. At the point of use, compare the intended operation with the decoded command. On recovery, validate the stored association again. A service response that lacks a trustworthy link to its request needs an explicit correlation assumption or stronger protocol. A local type cannot supply missing remote evidence.
4. **Observe independently.** Compare what each fake service actually received with the original request held by the test. Keep that observer outside the modules being edited. Exercise the successful path too. Rejecting everything could satisfy a prohibition on bad payments.

These are design recommendations. The current [token](../04-bench/exp2-payout/approval.gamma#L10) contains a request, approver and epoch. Its example verification does not bind an amount. A production claim would need a trusted immutable lookup or approval of the complete intent, plus a separate argument about provider behavior. Even this stronger local design cannot settle what the provider did during a lost reply.

## What earns its complexity?

| Problem in an edit | First technique I would try | What would justify more |
|---|---|---|
| A calculation rounds incorrectly or a batch assigns failure to the wrong item | Ordinary pure function with an independently stated relationship between input and output. Test examples and prove the relationship where practical. | Subtle arithmetic, unbounded inputs or attribution across a variable-size batch. The [Writer proof](../04-bench/safety-attribution.md#did-the-same-pattern-appear-outside-payout) already demonstrates value here. |
| A caller constructs an approval or substitutes a new amount | Hide construction and remove the independent argument. Restrict who can issue effects. | If distinct valid values repeatedly meet and must agree, try a type that records which request a value belongs to. Measure how often programmers need extra annotations or proofs. |
| An exit abandons a child | Make starting work return responsibility for completing it. Track transfer and discharge on every path. | If ordinary scoped cleanup cannot span persisted interruptions, the current linear checker is promising. Correlation with the actual job remains necessary. |
| A retry races a cancellation, a timer disappears on upgrade or a scheduler never wakes | Keep durable progress explicit. Explore event orders and test old databases against new code. | Use temporal properties for behavior across steps. State which events, payloads, bounds and fairness assumptions the model actually includes. |
| A serializer sends a different value | Validate the boundary and check what the recipient observes. | A stronger proof needs to include the serialization and storage path or explicitly trust it. A stronger type inside the caller alone leaves this hole open. |

A contract also needs an enforcement mode. A runtime guard chooses what happens on this input. A static obligation asks a checker to reject code unless it can establish a claim. An independent test supplies concrete observations. A model describes possible histories under stated assumptions. The [three payout sketches](payout-languages/README.md) illustrate how someone might write or read such a program. Their spelling supplies none of those guarantees by itself.

## The next comparison must be able to change the decision

**First test whether a language earns its keep.** Retain the [five-release comparison and its decision rule](../04-bench/payout-evolution.md#score-and-decide). Both implementations already use explicit states. Give both the same checked interfaces and the strongest practical TypeScript comparator. Keep the observer, old snapshots, simulated services and original promises outside the edit. Treat every published example here as calibration. Count shared runtime wins once. If protection and maintenance cost tie, prefer the library.

**Separately test whether authors should have to write states.** Compare explicit handlers with direct functions using the same effects, checks, runtime and observable contract. Start with a sequential retry and an overlapping Writer batch. Include a valid internal refactor and a late response from before an upgrade. Measure missed faults, valid changes rejected, repair time and whether a reviewer can predict the affected caller after a crash. If the two implementations have different enforcement, report that difference and leave the syntax question open.

**Test the general claim away from workflows.** Give each approach a pure batch function with no timers, external calls or restarts. Mix in-memory edits and stored writes. Supply receipts for only a prefix of the stored writes. Require the exact result for each original caller, including a read between two writes. Change grouping without changing those results. Then repeat at the storage boundary. This separates a mistake in the calculation from a mistake translating a receipt. It gives ordinary functions a fair opportunity to win.

The [original thesis](gamma-thesis.md) survives as a hypothesis about a demanding class of systems. The useful question for each new feature is which previously possible mistake becomes impossible, visible earlier, or easier to diagnose, and what safe edits now cost more. There is still no measured result for long-term maintenance by coding agents in Gamma.

# What helps people write safe code?

The [standalone language decision](standalone-gamma.md) sets the direction following this study. The [new language proposal](gamma-from-scratch.md) applies these findings to an unimplemented language sketch. The [verification plan](gamma-verification.md) lists the claims a build would have to support.

**After three experiments, 13 December 2026.** I would keep the existing compiler as a research instrument. For a new application today I would start with ordinary modules, a restricted interface for external operations and independent checks on the results. I would invest in Gamma's ability to track unfinished work across branches. I would defer a new general-purpose language or a full dependent-type rebuild.

## What changed my mind

| Question | Strongest observation | Decision |
|---|---|---|
| Can ordinary functions carry stronger guarantees? | [A Writer calculation in Dafny](../04-bench/writer-module.md) rejected seven planted faults with an exact rule about each caller. A weaker contract rejected two. The same proof accepted a plausible shorter receipt list supplied by faulty SQL. | State the answer independently of the algorithm. Preserve evidence for the inputs outside the calculation. |
| Should programmers write every state by hand? | [Generators and handlers](../04-bench/handlers-and-replay.md) agreed on all 2,440 paired runs, including wrong answers. Changing what recovery remembered changed which upgrades worked. | Require an inspectable record of outstanding work. Let the authoring style follow the task. |
| Does a new language improve repeated agent edits? | [Six five-release histories](../04-bench/agent-maintenance.md) exposed an earlier rejection for lost work, a false liveness alarm on a safe refactor and a feature implemented entirely outside Gamma. | There is a case for a specific static check. The whole-language advantage remains unestablished. |

The experiments varied different things. The first compares contracts in one verifier, the second holds the execution machinery fixed and the third compares two stacks on the same runner. Adding up all the defects or executions across them would be meaningless.

The strongest result for Gamma so far is specific. It can reject a change that loses an existing obligation in code where exhaustive TypeScript accepts every branch. The strongest result against the present design is just as specific. **An implementation can use every handle correctly and still pay 100 after compliance checked 1.** [Two separate edits demonstrated this](../04-bench/safety-attribution.md). One was in the application, the other in storage. Both passed all 20 payout tests.

## How we got here

The [starting question](../journal/2026-12-10-starting-point.md) concerns software that stays correct through cheap, repeated edits. The Pi failures made durable code a demanding place to start. A program could settle an edit once and still assign it another edit's failure. A host could go to sleep while recovery work remained.

The [first control-flow decision](../journal/2026-12-10-execution-models-bet1-vs-bet2.md) solved a specific design conflict. An atomic handler cannot both finish its transaction and remain blocked inside it waiting for an external result. Saving what it needs and resuming on a reply gave us a place to examine crashes, cancellation and migration. That is still a good reason to expose durable state to reviewers.

Three different claims followed.

| Claim | Judgment |
|---|---|
| The program must retain enough information to resume outstanding work correctly. | Yes for these workloads. A stored state, a checkpoint or replayable history can provide it. |
| A human should always have to write the program as explicit states. | Unsettled even for payout. The [TypeScript reducer](../04-bench/exp2-payout/ts-baseline/payout-flow.ts#L213) and [Gamma program](../04-bench/exp2-payout/payout.gamma#L126) both do this. The separate matched experiment varied it on two smaller tasks and found no difference in observed behavior. Human review remains unmeasured. |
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

## Where I would draw the boundary now

**Keep ordinary calculation ordinary.** A pure function can decide which edit failed and which read preceded it. A test or proof can demand an answer for each original caller. Only the few places where independently created values meet may need more information in their types. The Writer example needed a relationship to the intended receipt count. Hiding constructors by itself never supplied it.

**Make interruptions reviewable.** For a sequential retry, show the original request, previous attempts and next wakeup. For overlapping writes, show which callers each outstanding receipt would settle. Named states can be a useful way to expose choices when many events race. A program with ordinary control flow can also expose those facts. In the matched trial, keeping every past storage command still left ambiguous ownership. Retaining the owner map resolved it. A live upgrade needs both the old mapping and a way to interpret it.

**Put the strongest restrictions on operations with consequences.** Starting work should create a responsibility that the program must transfer or finish. This is where a static check earned its place. Give retries an existing operation to repeat. Remove a separately editable amount from the call. Keep the original intent available at the last controlled point before delivery. An agent can still change the small module that performs delivery, so exercise it with a recipient that can distinguish correct from incorrect calls.

**Make verification costs visible.** An extracted helper left the executable correct on the failing trace and made the model lose the reason for draining. Inlining just the calls restored all twelve affected model checks. At the other extreme, adding a caller reference changed the guarantees of the application without changing a single Gamma model. Both outcomes are warnings about how much confidence a passing or failing result warrants.

## What would change this recommendation?

A language becomes more compelling if it consistently rejects mistakes across module and persistence boundaries that a well-designed library cannot prevent at comparable cost. That comparison must count edits to wrappers, proof repairs, rejected valid changes and time spent reviewing them. We lack the human data for the [original decision rule](../04-bench/payout-evolution.md#score-and-decide). If the benefit stays concentrated in one check, a focused checker on ordinary code deserves the next trial.

For the existing Gamma prototype, I would first connect starting an operation to ownership of that exact operation and make unsupported model translations visible. Then repeat the comparison on overlapping Writer batches. A single approval followed by a retry lets an interface hide many choices. Correctly assigning partial receipts to multiple callers after a restart is a harder test of the [original thesis](gamma-thesis.md).

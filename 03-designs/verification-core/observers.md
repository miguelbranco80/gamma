# One way to ask questions about a history

[Design overview](README.md) · This defines the proposed `Observe` interface. It is internal verification machinery. No new policy syntax is required for the first examples.

A program performs a transition. A reviewer asks whether it is the sixth payment, whether it answers Ann, whether the amount changed or whether the original task still has a way forward. The verifier needs to remember different facts for each question. **What changes is the observation, while the meaning of the transition remains fixed.**

## Which events exist?

Derive these labels from the [decision](decisions.md) and [runtime rules](runtime.md). They are proposed semantic distinctions. Today's logs do not record every label.

| Observation | Minimum identifying facts | What it establishes |
| --- | --- | --- |
| Admitted, declined or deduplicated input | Scope, instance, event occurrence, supplied identity, channel, result | Whether this input began new work |
| Evaluated or proposed | Build, transaction, decision occurrence, site, operands or proposed action | What the program attempted, including a failure before publication |
| Committed group or rollback | Store, group identity, constituent decisions, before and after, reason for abort | Which proposed changes, local answers and commands became durable |
| Claim and handoff | Owner, operation, attempt, generation, captured arguments, clock samples | Which request a worker acquired and passed to an adapter |
| Arrival and recipient decision | Recipient namespace, operation identity, delivery occurrence, original subject, evidence | What an external authority saw or did, if it supplies that evidence |
| Caller answer or public read | Ticket, checkpoint or view version, value, group or read point | Which answer a client could actually obtain |
| Crash, reopen, migration and service availability | Affected component, surviving identity mappings, profile change and order relative to other events | Which assumptions and obligations carry over |

A runtime-derived label must be checked against the implementation at its own boundary. An adapter saying “success” cannot manufacture a recipient decision. An authenticated receipt may justify such a conclusion only under a declared relation to the recipient's state. A callback queued after commit is a possible future observation.

Keep the causal order. For example, a command's publication precedes its handoff, and an arrival follows the corresponding transmission. Two independent stores need not share a trustworthy global timestamp. Model all permitted orders when the question can distinguish them. A passive observer cannot impose a tie-breaker on the program.

## A small interface

A monitor consists of an initial value, a total update function, queries on its state and a scope for the identities it tracks. Update the monitor on **every** relevant label. If it observes publication, feed it the ordered committed records or the final public state as specified by its question. If it observes attempts, keep the failed prefixes too.

```text
start(program scope, entry evidence) → m₀
update(m, event)                     → m'
question(m, current world)           → predicate or pending obligation
```

Compose the monitor with the base system by adding its state to each configuration. The program chooses the transition. The monitor follows. In a proof use the product as the input to the [ordinary induction rules](obligations.md). In a temporal model generate updated observer variables on each action. In replay fold over the corresponding observed events. This gives all three consumers the same definition of a question.

On an uninteresting event leave the monitor unchanged. On impossible or missing evidence flag a mismatch or record uncertainty. **Never veto the event.** Both successful and failing observations need representations. A total deterministic extension with an initial value and no influence on enabled actions projects back to the original histories. Prove this once for a restricted monitor construction, then check each instantiation for totality, data dependencies, finite bounds and absence of effects on the program. A general TLA+ policy extension still needs its own correspondence check.

A language `enforce` rule is different. It changes the decision by checking a predicate. The monitor can ask separately whether the program ever proposes an action that this predicate rejects.

## Which identity?

[Parametric trace monitoring](https://arxiv.org/abs/1112.5761) separates events belonging to different parameter bindings. [P monitors](https://p-org.github.io/P/manual/monitors/) illustrate how selected events can drive a separate property state machine. In Gamma one event can extend several related histories. Mapping it to a single global key would discard important information.

```text
One original order         → several committed attempts
One attempt                → possibly several read claim generations
One external operation     → possibly several deliveries
One Writer batch           → several distinct outstanding tickets
One published local reply  → one ticket and one resumed caller
```

Each arrow is backed by evidence. Read the order from admission, the claim from the actual row and the route from the bound queue. Copy relations through migrations. Validate admissible uniqueness and cardinality instead of inferring them from field names. Keep store scope separate from recipient scope. A bad program can change the identifier it sends. Grouping payments by that **outgoing** key would turn one payment with two keys into two apparently correct histories. Use the independently admitted identity as the anchor.

### Payout as an instance

For the five-issue claim choose the freshly admitted instance as scope. This is narrower than counting one logical order across different stores.

```text
start       q = 0
commit G    k = number of new bank_payout instructions in G for this instance
            q' = q + k
other       q' = q
safety      q ≤ 5
witness     q = 5
```

The implementation supplies the command kind and actual transaction. The owner supplies the ceiling. Neither supplies an equality with `attempts`. The verifier proposes and proves that separately. If only the two questions above matter, `min(q,6)` is a sufficient summary for nonnegative increments. Check the equivalence `min(q+k,6) = min(min(q,6)+k,6)`. An observer limited to five that refuses an increment at five changes the program. For other questions, such as the exact number of retries after a reset, the saturated value may be insufficient.

For the remote debit claim use a different observation. Relate recipient operations to the original order and count **distinct committed ledger changes**. Two copies of the same receipt are one change if a reliable authority identifies them that way. Two debits under one reused request ID remain two changes. This question cannot be answered from `q` alone.

### Writer as an instance

Keep the intended tickets from the queue separate from the actual replies and worker cursor. A minimal history observer for order has an outstanding sequence and a sticky error bit.

```text
on admitted local call(t,subject)    append the fresh ticket, retain subject[t]
on published answer(t,r)             if empty or head ≠ t, record a violation
                                    otherwise remove the head
                                    check r against the original subject and evidence
on rolled-back reply                retain outstanding tickets
on committed upgrade                preserve tickets through its checked mapping
```

“Sticky” means that later correct replies do not erase the violation. If the route is wrong, record both the expected and actual ticket and keep the base system running. If the answer is valid in shape but external evidence is absent, data equality and evidence availability get separate results. A claim about the worker's next watch additionally observes its proposed target. A claim about eventual resolution additionally tracks every unanswered ticket.

The [full invariant](writer.md#3-a-proof-for-the-small-queue) includes the worker cursor, the binding and the waiting tasks. The smaller observer can independently detect reordering even before the full proof succeeds.

## Which histories are actually known?

For a complete finite execution prefix and an eventual obligation, [Bauer, Leucker and Schallhart](https://cs.uwaterloo.ca/~bbonakda/teaching/CS745/papers/RV.pdf#page=5) distinguish properties settled by every continuation, violated by every continuation and still undecided. A production log adds another uncertainty. Parts of the past itself can be missing.

Let `Possible(log)` be the set of full histories consistent with the observation, ordering rules and declared evidence assumptions. The following is a specification of how to interpret partial evidence. Computing this set exactly may be impractical.

| Situation | Correct interpretation |
| --- | --- |
| No compatible history | Inconsistent log, contract or model. Investigate the mismatch |
| Every compatible past already violates a safety rule | Established violation for those recorded facts and assumptions |
| Both a clean and a violating past fit | Unresolved. Name the missing discriminator |
| All compatible prefixes are clean | Clean through the observed scope. Future obligations may still be pending |

An implementation can keep a conservative set of possible monitor states, as the [current model cross-check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/crosscheck.mjs) keeps possible graph positions. A spurious member can prevent a conclusion. It cannot supply a concrete witness on its own. Require a realizable history before treating a nonempty approximation as evidence of consistency.

For Writer, an abandoned dispatched row with no receipt fits both “no write” and “one write, reply lost”. For Payout, two independent ledger rows attributed to one admitted order can settle a double-debit question even if a local callback disappeared. In each case a stronger answer requires an observation that distinguishes histories.

## What the verifier can supply automatically

Generate questions about definedness, ownership, live routes, duplicate settlement, unhandled work, trigger reachability and preservation of declared views from the corresponding language and runtime constructs. Instantiate monitors for explicit policy operators such as `sent` and `seen` according to their defined observation points. For newly suggested properties, show the observed relation, a discriminating example if possible and the missing independent decision.

Most applications should need no hand-written observer for standard runtime laws. A new obligation such as “two submissions for the same booking across databases are one purchase” needs a declared binding and an authority that enforces or records it. Adding a more powerful solver cannot supply that business choice.

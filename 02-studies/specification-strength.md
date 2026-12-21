# What does a correct implementation leave undecided?

The local [contract review](../04-bench/exp17-computation/review.md) uses different kinds of evidence. These sources explain why one successful check rarely substitutes for another. I read the sources below. The local SMT queries and Dafny proofs are our own experiments. I did not run IronSpec, DafnyCert or Rodin.

## Is the statement strong enough?

The [DafnyCert preprint](https://arxiv.org/pdf/2611.15548#page=4) distinguishes an empty input domain, an admissible input with no possible result, an input with multiple results and a specification that fixes one result throughout a nonempty domain. A uniqueness check alone can pass on an impossible specification. A verified method producing a result for each admissible input supplies a separate existence argument. The paper's stronger evidence of ambiguity is a second verified implementation and an input on which it gives a different answer.

In the [search trial](../04-bench/exp17-computation/reproduce.md#two-shelves-and-a-second-search), the partition predicate alone implies at most one answer. If two indices differed, the element at the earlier index would be simultaneously below the key and at least the key. The proved search supplies existence on sorted inputs. Changing the desired ordering of equal values could still give a unique answer to a different question.

In the [warehouse trial](../04-bench/exp17-computation/strength.md), the SQL-backed executions supply concrete pre-states and events. A solver can hold a subset of the output fixed and look for a second allowed value of a public field. That is weaker evidence than another implementation. The shipment example also has the stronger evidence in the projected model. These are close to the distinction in the paper, with an explicit choice of which fields an observer compares.

## Which behaviour did the specification forget?

[IronSpec](https://www.usenix.org/system/files/osdi24-goldweber.pdf#page=5) uses changes to the specification that leave an existing proof successful as leads for investigating which behaviours the specification might inadvertently permit. Separate properties over the specification can expose the discrepancy or show it is deliberate. This is a different experiment from changing an implementation under a fixed contract. In the [joint edit](../04-bench/exp17-computation/strength.md#a-unique-answer-can-still-be-wrong) both code and the owner's answer table change together. The original, independently recorded expectation provides evidence that agreement between the two new artifacts lacks.

[Dafny's proof dependency discussion](https://dafny.org/blog/2023/10/27/proof-dependencies/) examines contradictory assumptions, redundant facts and unreachable program points. These can make a proof misleading even before asking about multiple possible outputs. An outcome condition that fires only when an implementation chooses to open a payment has another limitation. A program can remove the triggering behaviour in just one class of schedules and retain useful nonempty witnesses in another class.

## Can an implementation rely on the fact again?

The [Rodin handbook for Event-B](https://stups.hhu-hosting.de/handbook/rodin/current/html/machine.html) distinguishes invariant preservation, the relation to an abstract machine, unchanged variables and progress obligations for selected events. The [proof obligation inventory](https://wiki.event-b.org/index.php/Proof_Obligation_Names_%28Rodin_User_Manual%29) also distinguishes definedness and feasibility. In a function a precondition is available on entry. In a service a caller relying on the same fact indefinitely needs to establish it at creation and preserve it at every relevant update, including restoration and migration in the actual execution model.

An unchanged variable in an action has a concrete meaning in Event-B. A partial postcondition on a returned record may omit fields deliberately. Unmentioned fields in such a relation have no implied equality to their old values. An explicit frame condition names what must stay the same. Freezing every field would also forbid intended representation changes.

## Which choices belong to the environment?

Section 2 of [Lynch, Mansour and Fekete](https://groups.csail.mit.edu/tds/papers/Lynch/podc88-datalink.pdf#page=3) distinguishes input actions from actions controlled by an automaton, with a transition available for each input in each state. This makes room to model refusal or ignoring a submission explicitly. Input availability by itself says nothing about the subsequent business response.

[The Temporal Logic of Actions, section 5.3](https://lamport.azurewebsites.net/pubs/lamport-actions.pdf#page=12) explains fairness in terms of opportunities to take actions. A bank worker can be perfectly fair and never execute a payment if no payment was requested. In the [approval schedules](../04-bench/exp17-computation/review.md#3-payout-can-succeed-and-still-lose-an-approval) the environment supplied a valid approval and was ready to pay on request. Requiring an actual bank call as a premise of the success condition would discard precisely the executions that lost that approval.

Two different public receipts can be legitimate when a provider chooses its own reference. Uniqueness of the entire history is then the wrong question. One can instead fix the service choices and ask whether the reported receipt agrees with the supplied one, or compare the projection the caller cares about across all allowed schedules.

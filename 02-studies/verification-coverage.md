# What can a finite check see?

Consider three different changes to a durable program. A negative lookup leaves
the client waiting for a new input. A delay changes from 30 ms to 1 ms. A
formatter drops the second item only when the two items are equal. An observer
of command names can see exactly the same successful sequence in all three.
Existing work separates the questions by changing what the observer can see.

## When the service goes quiet

In input/output conformance testing, the set of possible observations after
a trace can include quiescence, conventionally δ. The implementation offers no
spontaneous output from a quiescent state. It can still accept an input and
produce further output. It matters where the boundary is drawn. A client
waiting for an operator and a network holding an old request can coexist.

[Brandán Briones, Gerhold, van den Bos and Stoelinga](https://arxiv.org/pdf/2507.18205)
study how to relate two ways of testing such systems (sections 2–4). Their timed
construction separates the opportunities for output from the point at which
silence is observed, using a fixed timeout. The correspondence theorem depends
on that construction. It gives no reason to conclude that a real network has
discarded a message by the time a client times out.

The [P monitor interface](https://p-org.github.io/P/manual/monitors/) makes
a related distinction practical. An observer can see a chosen set of events
and change its own state synchronously. It cannot send another event to rescue
a stalled system. A safety check about what a client does **if** an operator
acts and a liveness check about eventual resolution have different obligations.
One can hold even if nobody ever acts.

## When an action becomes eligible

[Lamport, *Real Time is Really Simple*](https://lamport.azurewebsites.net/pubs/real-simple.pdf)
models time with a variable that advances in a separate action. The discussion
of timers (pp. 8–10) separates three decisions.

* A lower bound can disable an action until an instant.
* An upper bound can restrict how far the clock advances while an obligation is live.
* Intervening actions can preserve, cancel or reset the obligation.

If a clock reads 107 on approval and a 30 ms timer is armed, a lower bound
alone allows processing at 137 or 152. It forbids processing at 136. A timer
armed at 108 with immediate delivery has a different lower bound but can have
the same event history. Counting event occurrences cannot distinguish the two.
A deadline on a competing action, such as cancellation, also requires specifying
what that action may do at the boundary.

The [UPPAAL semantics](https://docs.uppaal.org/language-reference/system-description/semantics/)
distinguish delay transitions from actions. Locations, invariants and urgency
can prevent delay. The mere availability of an ordinary transition does not
make it urgent.

[Alur and Dill](https://www.cmi.ac.in/~madhavan/courses/verification-2011/alur-dill-tcs-94.pdf)
(pp. 201–203) form equivalence classes of clock valuations. With just one
threshold, strict and non-strict comparisons can distinguish the boundary
from either open interval. With multiple clocks, even the relative order of
their fractional parts can matter. Three samples around a tick are useful
tests. They justify a reduction of the entire input space only with a
separate argument that behavior is constant on each class.

[Hessel and colleagues](https://uppaal.org/texts/FATES03.pdf) (section 3.4)
project traces onto actions and delays that the tester can control or
observe. Internal actions may disappear, adjacent delays may combine, and
the test still needs a verdict for an observed output. For a persisted
alarm, the saved deadline and delivery time are two independently observable
values. Knowing when a handler ran need not tell us when it was first due.

## Which inputs are interchangeable?

The [Oxford concurrency group's account of data independence](https://www.cs.ox.ac.uk/activities/concurrency/research/dataindependence/)
explains why checking small representative domains can work when data can
only be stored, copied, selected or tested for equality, subject to the
conditions of the relevant theorem. Even under equality alone there are
two distinct patterns for a pair of unconstrained inputs. Ten distinct pairs
of unequal values all exercise one pattern. Concatenating strings and
comparing the results adds operations outside this simple argument.

[DART](https://patricegodefroid.github.io/public_psfiles/pldi2005.pdf)
(sections 2–3) instruments execution, records constraints associated with branches
and changes a decision along an observed path to obtain another concrete
input. A formatter that takes a special branch on equality suggests a useful
test even before it suggests a proof. The generated input still needs a
correctness criterion independent of the formatter. A symbolic search can
also miss paths when it cannot model an operation precisely.

## Which execution does a model describe?

[Cirstea, Kuppe, Loillier and Merz](https://arxiv.org/pdf/2404.16075)
allow a trace to supply partial information about changes to specification
variables. The checker searches for a compatible execution of the specification.
Their examples (sections 4.2–4.3) show why the choice of observations matters. A
counter can lose the identity of a participant that a set would preserve.
The atomicity of the recorded steps can also disagree with the specification.

There are two quantifiers here. For **one** recorded run there might exist a
matching path through the model. A model checker can separately establish that
**every** reachable model state satisfies an invariant. Combining these facts
still leaves the question of which other implementation executions the model
covers. A dropped input, an omitted clock and a never-sampled branch are three
different ways to leave executions outside the claim.

[Hackett and Beschastnikh, *TraceLinking Implementations with Their Verified Designs*](https://www.cs.ubc.ca/~bestchai/papers/oopsla25-trace-link.pdf#page=6)
(sections 3.1–3.2) describe a checker for programs compiled with PGo.
The translation of observations to TLA+ and TLC are trusted. The traces
can expose mismatches involving generated code, environment behavior and
the logging code itself. If a value is recorded on a write and a different
value on the following read with no intervening operation, a discrepancy is
observable. The discrepancy alone need not identify which component is at fault.

For a durable command, there can be independent observations at the time
of a decision, in a saved row and at a delivery. A type-correct change
between two of those points can survive validation of either one alone.
A change before all three points requires a fourth source of information,
such as a reviewed rule about the intended date. Two observations taken
from a single mutable object after delivery may both show the later value.

## Checking one translation

[Necula's compiler validator](https://people.eecs.berkeley.edu/~necula/Papers/tv_pldi00.pdf)
relates the intermediate programs on either side of a particular optimization.
Its simulation argument checks what happens from related points until another
related point is reached. Inferring a correspondence and checking the
correspondence are separate tasks. This is attractive when a compiler changes
often. An individual result can fail validation without requiring a proof
covering the entire compiler.

[Mebsout and Tinelli](https://homepage.cs.uiowa.edu/~tinelli/papers/MebTin-FMCAD-16.pdf)
extract certificates for invariant checks on infinite-state systems. Their
work separates the safety argument, based on an inductive strengthening,
from evidence about the translation to the solver's representation.
The latter uses observational equivalence of two translations. Agreement on
one Boolean verdict would leave both the property and the translation
largely unchecked.

[Konnov's study of TLA+ tools](https://arxiv.org/pdf/2612.06013) (sections 3.3–3.4)
describes two useful alternative sources of expected behavior. One is a
transformation whose effect on the answer is known. The other is a graph
built first, with known reachability, and then encoded in a specification.
An external calculation can predict which answer a given bound should
produce. The graph also makes it possible to ask which transitions led to
a set of reachable states.

For example, suppose that both a timeout and a negative reply can leave a
client waiting. A delayed effect can arrive from either waiting state. Even
if the observer remembers which reply occurred most recently, deleting one
of the two incoming transitions to the state marked “arrived” can leave
every state reachable. An equality check on the two sets of states will
then pass. Comparing successors of each reachable state distinguishes the
two transition systems. This is practical when the entire finite graph
fits in memory. It does not produce an inductive certificate about other
input domains.

## Which inputs are enabled?

[Notes by Nancy Lynch, section 4](https://groups.csail.mit.edu/tds/papers/Lynch/Lifetime_Contributions_Book-2.pdf#page=22)
describe a choice made in I/O automata. Each action in the input alphabet
has a successor from every state. The environment supplies the input. The
component controls its response. A lack of response may itself be an
allowed outcome. A protocol that admits only replies correlated with an
outstanding request needs to represent that restriction somewhere. One
option is a separate component for the channel. Another is to check the
smaller alphabet that the channel presents in each state.

[Lamport's treatment of stuttering](https://lamport.org/tla/book-21-07-04.pdf#page=108)
distinguishes variables of interest from steps that leave them unchanged.
Dropping the name of the input can make two different deliveries look
identical. If a specification observes only whether an operation is
pending, success and a timeout may both clear that bit. Refusing one of
the two inputs can have no effect on any state predicate over that bit.

A useful finite test is to derive the set of eligible inputs from the
interface at each state and compare it with the labels on outgoing edges.
The projected state must include anything used to decide eligibility.
For a deferred queue, checking membership is insufficient if only the first
eligible element may run. Counting labels is also insufficient. Two
different inputs can share a target, and one input may have many outcomes.
Showing that each allowed input has some successor still leaves open
whether every permitted outcome is represented.

## Checking the question separately

A [history variable](https://lamport.azurewebsites.net/pubs/auxiliary.pdf#page=19)
can remember which events occurred. Lamport and Merz give conditions for
adding this information while preserving the original behaviors after hiding
the variable. A request counter can therefore serve as an observer separate
from the counter that decides whether to retry. Care is needed with
fairness. If the observer changes while all original variables are unchanged,
a step can become visible to a fairness condition that mentions the larger
tuple. A separate change of generation can make the underlying delivery
observable even before the counter is added.

[Clarke and colleagues](https://www.cs.cmu.edu/~modelcheck/onr/pubs/abstraction03clarke.pdf#page=4)
describe validating candidate counterexamples and refining a model after a
spurious one. Treating a guard as an arbitrary choice admits paths that a
saved value cannot take. Replaying a concrete execution can demonstrate a
particular disagreement. Full counterexample feasibility depends on all
values and the actual transition relation. A single history rarely decides it.

[Konnov's account of parametric intervals](https://konnov.phd/assets/doc/konnov-habil19.pdf#page=96)
uses threshold tests to choose distinctions in an abstract domain. For a
fixed natural threshold `N` and nonnegative increments, a small special case
retains exact values through `N` and groups everything larger. Subtracting
one from the grouped value can produce either `N` or a larger result. An
unrelated assignment has even less information. An unknown and a known
large value have different meanings.

## Infinite paths in a finite graph

[Specifying Systems, chapter 8](https://lamport.azurewebsites.net/tla/book-02-02-28.pdf#page=107)
defines `P ~> Q` by requiring at each position satisfying `P` that `Q` hold
there or later. The outer repetition is part of this operator. An unrelated
predicate conjoined with this expression is evaluated at the current
position unless it too is placed under a temporal operator.

[Weak fairness](https://lamport.azurewebsites.net/tla/book-02-02-28.pdf#page=113)
considers steps of an action that actually change the variables. Continuous
availability of a reply of some kind can be satisfied by an infinite
sequence of timeouts. Fairness on a particular success reply is a stronger
assumption when that reply remains possible during the timeout loop.

For a finite graph, an infinite path eventually visits some states
repeatedly and the rest only finitely often. The recurring states are
mutually reachable. [Sütő, section 5.3](https://www.risc.jku.at/publications/download/risc_6708/23-07.pdf#page=41)
describes a test for weak fairness on a strongly connected component. Each
fair action must be disabled somewhere in the component or have an
execution that stays inside it. Enabledness uses the original graph,
including exits from the component. A finite closed walk can visit every
required state and edge and then repeat. For specifications allowing
stuttering, even one state with no changing step can support an infinite
behavior.

[Vardi and Wilke, section 4.2](https://www.cs.rice.edu/~vardi/papers/wal07.pdf#page=52)
give a generalized Büchi construction. Guessing truth values for temporal
subformulas requires a separate acceptance condition for eventualities.
Consider the equation `F p = p or next(F p)`, where `F` means eventually.
On a cycle with `p` always false this equation admits a permanently true
guess. Requiring each promised event to occur or cease to be promised
excludes that guess. In the fragment built from state tests, Boolean
connectives and leads-to, `P ~> Q` can be written as
`not F (P and not F Q)`. Each eventuality can change from true to false
at most once along a path. In the recurring component each true one must
have its target somewhere in that component.

## Checking a result without repeating the search

[McConnell, Mehlhorn, Näher and Schweitzer](https://people.mpi-inf.mpg.de/~mehlhorn/ftp/master.pdf)
use shortest paths as a tutorial example in section 2.4. A proposed solution
comes with distances and a tree. The checker examines the edge inequalities,
the source and the tree. It needs no justification for the order in which
the search considered vertices.

A related construction applies to an upper bound on accumulated cost. Assign
each vertex a number `r`, with zero at the source. Require
`r(u) + cost(u,v) ≤ r(v) ≤ B` on each edge, reversing the direction used
for shortest paths. Induction on the length of a walk then bounds every prefix
by `B`. A walk with cost `B` shows that the bound is tight. Zero-cost cycles
can occur arbitrarily often. A reachable positive-cost cycle precludes
such a numbering for any finite `B`.

[Alkassar, Böhme, Mehlhorn and Rizkallah](https://people.mpi-inf.mpg.de/~mehlhorn/ftp/VerificationCertComps.pdf)
distinguish three arguments in section 2. An implementation checks a predicate
over its concrete data. An abstraction maps these data to mathematical ones.
The predicate on the mathematical objects implies the desired result.
A proof of that final implication can coexist with a dropped edge in the
input decoder. [Namjoshi](https://kedar-namjoshi.github.io/papers/Namjoshi-CAV-2001.pdf)
studies the corresponding problem of producing independently checkable
evidence for temporal properties of transition systems.

## Fairness and replacement

[Lamport, Safety, Liveness, and Fairness, section 4](https://lamport.azurewebsites.net/tla/safety-liveness.pdf#page=6)
defines weak fairness using suffixes of a behavior. If an action remains
enabled at every position of a suffix, an occurrence is required in that
suffix. The action is restricted to steps changing the observed variables.
The [alternating-bit tutorial](https://lamport.azurewebsites.net/tla/tutorial/session11-2.html)
discusses why recurring availability can require different assumptions.

Consider a slot that can be eligible for service and an input that cancels
the waiting item and inserts another. Service for every uninterrupted item
allows a suffix of unending cancellations. Demanding service whenever the
slot stays occupied would exclude that suffix.

One encoding gives service separate weak fairness conditions for two
alternating marks. While eligibility continues, a mark must stay constant
across steps that neither serve nor cancel, and change on cancellation
without service. A suffix of uninterrupted waiting without service then has
a constant mark. Conversely a suffix of eligible waiting with a constant
mark and no service contains no cancellations. Either condition therefore
excludes exactly the same bad suffixes. This argument does not establish
anything about the time between two services.

## An expiry date and the lifetime of an operation

[Lamport, *Real-Time Model Checking Is Really Simple*, section 2](https://opendl.ifip-tc6.org/db/conf/charme/charme2005/Lamport05.pdf#page=2)
distinguishes a countdown, an increasing counter and an expiration time.
For the last representation, the passage of time changes the comparison
with the clock. It leaves the stored date alone. Recomputing a date as
the current time plus a constant therefore has a different meaning from
retaining the old date, even if both comparisons still read “early”.

[Hessel et al., *Testing Real-Time Systems Using UPPAAL*, pp. 95–96](https://uppaal.org/texts/FMT2008.pdf#page=19)
describe finite observers for coverage. Their predicates can depend on
the transition taken, its source and target and the values of variables.
The observer follows the possible choices through a run. The distinction
matters for a saved date. Two arrivals at the same control location can
differ on whether the original date survived a previous transition.

[Featonby, *Making retries safe with idempotent APIs*](https://d1.awsstatic.com/builderslibrary/pdfs/making-retries-safe-with-idempotent-apis-malcolm-featonby.pdf#page=8)
discusses the tradeoff between how long the service remembers a request
and how late a valid retry can arrive. The EC2 example associates the
record with the resource lifetime and a subsequent interval. A fixed date
on all client submissions supplies only one fact in such an argument.
A queued or delayed request may reach the recipient after that date.
The recipient’s retention policy, treatment of late arrivals and choice
of key are separate premises.

### After records have been collected

[Liskov, Shrira and Wroclawski, *Efficient At-Most-Once Messages Based on Synchronized Clocks*, section 3](https://publications.csail.mit.edu/lcs/pubs/pdf/MIT-LCS-TR-476.pdf)
let the receiver forget an individual connection. It still remembers an
upper bound on the timestamps it has removed. A message for an absent
connection at or below this bound is a possible duplicate. A resilient
receiver bounds the timestamps it can accept before a crash and uses a
persisted bound during recovery. Conservative rejection can also lose
fresh messages. Their [discussion of clock synchronization](https://groups.csail.mit.edu/ana/Publications/PubPDFs/Efficient%20At-Most-Once%20Messages%20Based%20on%20Synchronized%20Clocks.pdf#page=8)
relates clock quality to which messages are accepted and the size of
the connection table. A recent timestamp on each *retry* would change
the identity being checked.

[Lee et al., *Implementing Linearizability at Large Scale and Low Latency*, sections 4.1–4.3](https://web.stanford.edu/~ouster/cgi-bin/papers/rifl.pdf#page=5)
distinguish an RPC in progress, a completed one whose result remains
available and a stale one whose result the client has acknowledged. A
delayed copy of the last kind can reach the server. It gets an error.
The design also requires checking the client lease before executing
its calls and storing the completion record atomically with the effect.

In both schemes, an absent result does not suffice to authorize work.
A system that forgets *all* evidence about an operation and will still
accept it as fresh after an arbitrary delay has a different contract.
An immutable expiration carried with the work and checked atomically at
the recipient gives a third, narrower rule. Two successful commits must
both be before that date, so it suffices to retain the first result until
then. This argument needs a trustworthy cutoff and clock. It gives no
assurance of any successful commit.

## Which part of a state does the client see?

[Abadi and Lamport, *The Existence of Refinement Mappings*, section 1](https://lamport.azurewebsites.net/pubs/abadi-existence.pdf#page=7)
split state into what the environment can see and the remaining variables.
A behavior of the visible part can have several internal explanations.
Changing an internal component alone repeats a visible state. They allow
such repetitions when comparing behaviors. Their implementation criterion
quantifies over complete external behaviors.

A status observation that depends only on a control tag has a particularly
simple inverse image. For each possible answer, collect the set of tags
that give that answer. Testing whether the answer is “waiting” then amounts
to testing membership in its set. Two internal tags may agree on the
answer. Renaming both tags can leave the observation unchanged. If one
tag can appear with two different answers, it cannot be assigned to one
set on the evidence of its name alone.

Checking one implication on visible labels is weaker than inclusion of
complete external behaviors. For example, an invariant requiring each
reported success to have a preceding approval can still hold when the
implementation stops reporting successes altogether. A witness rules out
that particular loss. It says little about which inputs can still obtain
a success.
## Preserving the answer to one question

Ball and Rajamani describe [Boolean programs](https://www.microsoft.com/en-us/research/publication/boolean-programs-a-model-and-process-for-software-analysis/)
and adding facts when an abstract program omits information a property
needs. Ball, Millstein and Rajamani's [account of predicate abstraction](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/tr-2001-10.pdf#page=3)
describes abstracting control with selected predicates and an unknown
value. The number of simultaneous predicates affects the cost of search.

Consider a decision with a Boolean field and an opaque revision. One
implementation returns success on true and conflict on false. A second
implementation reverses the choice. Projecting away the field gives
the same set of possible answers in each implementation. Keeping the
pairs of input and answer gives disjoint sets. Distinguishing the two
requires one bit and no enumeration of revisions.

An input predicate must still be available when the program stops
testing it. Otherwise removing a branch can remove the very case that
falsifies a rule. A history set adds another distinction. After one
true and one false answer it contains both facts. Recovering the answer
to the current request from that set alone is impossible.
## Agreement of expressions at a send

Gulwani and Necula describe [global value numbering](https://people.eecs.berkeley.edu/~necula/Papers/gvndet-journal06.pdf#page=2)
using Herbrand equivalence. The operators can be treated as uninterpreted
functions. Equal inputs to the same function give equal outputs. No
claim about the function's intended business meaning follows. Treating
conditional choices as nondeterministic permits a fact at a join only
when all incoming paths support it.

For a check that a request field equals the original amount, one can
substitute the assigned value for the field in the equality. This is
the assignment case of [Dijkstra's predicate transformer](https://www.cs.utexas.edu/~EWD/ewd04xx/EWD472.PDF#page=6).
A loop that preserves a saved amount admits that equality as an
invariant. A back edge that writes a different amount destroys the
argument even if a test stops on the first attempt.

A structural comparison can
miss equalities such as `n + 0 = n`. Also, two identical calls to a fee
function can agree on an incorrect fee. Checking a fee calculation
requires a specification independent of the helper. Finally, equality
of evaluated expressions alone does not establish that evaluation
terminates or completes without an error.

## Facts conditional on a constructor

Rival and Mauborgne discuss [trace partitioning](https://www.di.ens.fr/~rival/papers/toplas07.pdf#page=2)
as a way of keeping distinctions that an early join would discard.
They consider the precision and cost of representing alternatives and
choosing which distinctions to retain. A small special case partitions
a value by its last constructor.

Suppose a check handle is either `Some({ id = order })` or `None`.
The assertion “a handle exists” is false for one input. The assertion
“if present, its id equals the order” holds for both. Accumulate the
set of possible constructors. Within a constructor retain only facts
true on every incoming path bearing that constructor. A second `Some`
with a different identifier loses the equality. A failed approval
carrying a text message has no bearing on the request ID in a successful
approval.

This particular projection does not preserve a relation between two
different values. If two optional handles are never present together,
their separate sets of possible constructors can each still include
`Some`. A joint invariant needs more information.

## Can recording a history change a behavior?

[Lamport and Merz, *Auxiliary Variables in TLA+*, section 3](https://lamport.azurewebsites.net/pubs/auxiliary.pdf#page=21)
give conditions for adding information about the past to a specification.
Projecting away that information should recover the original behaviors.
One way to check the idea on a finite labelled graph is to compare each
state with its projection.

Let `p` map the extended states to ordinary states. Map the initial state
to its original. For every extended state `u` and every transition out
of `u`, require an original transition with the corresponding label from
`p(u)` to the projected destination. For the reverse direction, every
choice from `p(u)` needs a matching one **from this particular `u`**.
The two directions allow projecting a path and lifting a path one step
at a time. Comparing a union of all outgoing edges of states with the same
projection loses the second condition. One history can hide a missing
choice in another.

[Section 3.5 on liveness](https://lamport.azurewebsites.net/pubs/auxiliary.pdf#page=22)
also considers whether the relevant actions remain enabled and occur on
the same steps. For example, a fair action with two possible answers can
be split into two labels. Weak fairness of their disjunction and separate
weak fairness of each label need not agree. A step changing only recorded
history raises another question because the definition of fairness
distinguishes an actual change of observed variables from stuttering.
A comparison of finite labelled graphs depends on how labels represent
those actions. It does not validate the mapping to an implementation.

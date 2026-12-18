# Where does an automatic check get its question?

Checking a program without a handwritten theorem can mean several things. The source of the question determines what a positive answer buys.

| Input beyond the program | Source of the question | What success can mean |
| --- | --- | --- |
| Language semantics | An obligation built into every program | Every event in the modeled schedules gets a permitted disposition |
| An abstract domain | A family of properties tracked across every step | Every reachable value is included in a computed set |
| Executions | A hypothesized pattern in the samples | An equality held in the runs so far |
| A second program | A relation between the two versions | Matched computations agree under the chosen observations |
| A model and a log | A relation between observations and allowed steps | At least one modeled path fits the observed history |
| A retry protocol and storage semantics | The effect of replacing a run by one that retries | An observer cannot tell which of the allowed histories retried |

## Rules the author gets by choosing a language

[Desai et al., *P: Safe Asynchronous Event-Driven Programming*](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/pldi212_desai.pdf) make event handling a default question. Deferral permits a machine to postpone an input until it has a suitable handler. It creates a separate question about whether that input can remain deferred indefinitely. A complete list of handlers alone does not settle it. Neither property identifies the correct amount to pay when a handler runs.

[Patrick and Radhia Cousot's account of abstract interpretation](https://www.di.ens.fr/~cousot/COUSOTpapers/POPL77.shtml) relates the meaning of a program to a computation over abstract properties. Consider two branches setting a saved field to the same immutable argument. Keeping that origin at the join can establish a later equality. If one branch uses another argument, keeping both possibilities can be sound while losing the equality. A loop requires a result that survives taking the loop again.

Contrast that with a trace containing the value 17 in both columns on every row. The [Daikon manual](https://plse.cs.washington.edu/daikon/download/doc/daikon.html) describes detection of likely invariants from observed executions. A candidate equality can suggest a question for a stronger checker. Two unrelated inputs that always had the same value in the sample can also explain it.

## Checking many guesses together

[Flanagan and Leino, *Houdini, an Annotation Assistant for ESC/Java*](https://cormacflanagan.com/papers/fme01.pdf) start with a finite collection of candidate annotations. The checker can use one conjecture to justify another. When a constructor or method refutes a candidate, the next pass has fewer assumptions. It has to revisit results that depended on that candidate. Discarding guesses eventually stops. The remaining statements have the strength and limitations of the underlying checker.

Consider a record with a saved count and two states, Ready and Waiting. One conjecture says the count in Waiting is at most four. Another says increasing it on entry to Ready leaves at most five. A separate route arriving at Waiting with five refutes the first. Even if all paths into Ready passed the first check, that obligation has to be revisited. An induction over transitions needs a base case at every initial entry and preservation across every step, including ones returning to their starting state.

[Rondon, Kawaguchi and Jhala, *Liquid Types*](https://patrickrondon.com/research/papers/liquid-types-pldi08.pdf) infer refinements using a finite vocabulary of logical qualifiers. Their examples show how path conditions and value bindings contribute information. A vocabulary containing bounds on individual fields can miss the fact that two fields grow together. A qualifier comparing them may express that relation concisely. Failure with one vocabulary can be a limitation of the inference. The authors' measurements concern their OCaml benchmarks and qualifier sets.

## Can a calculation actually fail?

[The Astrée static analyzer](https://www.astree.ens.fr/) checks for categories of runtime errors in a restricted class of C programs. It approximates the values a program can have at a point. Proving that a divisor is outside zero on every path that evaluates it is enough to rule out division by zero there. When the approximation contains zero, an alarm can still be false. A statement about normal returns would leave a different hole. A computation that never returns normally could satisfy it.

[Kicillof, Grieskamp, Tillmann and Braberman](https://www.microsoft.com/en-us/research/wp-content/uploads/2007/01/p1-kicillof.pdf) combine model-guided sequences with symbolic reasoning about concrete inputs. [Tillmann and de Halleux's Pex](https://www.microsoft.com/en-us/research/publication/pex-white-box-test-generation-for-net/) uses a program's observed path to guide the search for another test. A concrete failing run can settle a question that an approximation left open. A collection of passing tests generally leaves untried inputs.

## Two executions of the same program

One customer asks a printer for two copies. The quote comes back with
three. A single trace can refute “every quote agrees with the order”.
It takes a comparison to show that changing the quoted quantity *alone*
can change a later booking while leaving the public display unchanged.

[Clarkson and Schneider, *Hyperproperties*, theorem 2](https://www.cs.cornell.edu/fbs/publications/1813-9480.pdf)
describe a reduction for safety conditions whose violations have finite
evidence across at most a fixed number of traces. With two copies, a
state can record both executions. An invariant can exclude pairs of
states with different visible results under the chosen input relation.
An observation that a booking has not appeared yet cannot establish it
will never appear. The position or endpoint of the comparison matters.

[Barthe, Crespo and Kunz, *Relational verification using product programs*](https://software.imdea.org/~jmcrespo/docs/FM2011.pdf)
study how to combine the two control flows. Some steps proceed together
and others can proceed on just one side. The choice of alignment matters
even for identical source. A shared timer event can be a useful
comparison point. If only one run has actually armed the timer, requiring
the same next event on both runs can omit precisely the schedule of
interest. A claim about matched successful decisions has a narrower
scope than a claim about what users can observe on arbitrary executions.

## A previous program supplies a reference

[SymDiff](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/paper-44.pdf) compares programs through Boogie. Its procedure matching controls which parameters and globals correspond. Its partial equivalence question asks whether terminating runs from equal inputs agree on their outputs. A hanging candidate needs a separate progress argument. A pair that agrees on the wrong result satisfies equality.

[Alive2](https://web.ist.utl.pt/nuno.lopes/pubs/alive2-pldi21.pdf) asks a directional question about pairs of LLVM functions. The target must refine the source under LLVM semantics. This matters for nondeterminism and undefined behavior. Bounding the loop reasoning limits which discrepancies the check can expose. Validating a particular translation and establishing that all runs of a compiler preserve meaning are different claims.

Even matching programs leave a choice about starting conditions. Comparing two empty instances cannot establish what the new one does with a half-finished request handed to it by the old one. See [the update studies](evolution-and-identity.md) for the role of the client.

## Protecting the mapping from execution to model

[Cirstea et al.](https://arxiv.org/pdf/2404.16075) record finite execution data and constrain TLC's search for a corresponding TLA+ execution. An observation can omit parts of the abstract state. Several modeled states can fit one record. A later observation has to extend some surviving explanation of the earlier ones. Matching each observation independently can splice together two incompatible histories.

Consider a store that can retain either the first or second answer. A log showing only the state name after each answer may fit both behaviors. Logging the request ID and the value returned to the caller can distinguish them. Even a correct trace validator only tests histories that somebody ran. See [the coverage study](verification-coverage.md) for the distinction between testing executions and checking transitions.

## When a retry changes the world

[Ding et al., *Automated Verification of Idempotence for Stateful Serverless Applications*](https://www.usenix.org/system/files/osdi23-ding.pdf) study user-visible behavior under retries and concurrent invocations. Their system, Flux, reduces the question to smaller simulation checks and uses logging for operations that need it. The work fixes a model of shared storage and describes limitations involving other stores and unbounded loops. In that setting it can reason about repeated effects. Merely knowing the arguments of an opaque call gives much less information.

[Gray and Lamport, *Consensus on Transaction Commit*](https://arxiv.org/pdf/cs/0408036) specify participants, preparation and the commit decision. Classic two-phase commit can block on coordinator failure. Paxos Commit changes the progress assumptions by replicating decisions. Both protocols require participating components. A provider offering only an ordinary request and an eventually updated lookup has supplied no prepare or commit interface.

A simple distinction follows. If an old request was lost, a missing receipt is consistent with no effect. If the request is delayed in transit, the same lookup can return the same answer and the effect can still occur later. A local decision based solely on this prefix must make the same choice in both histories. A provider that atomically records cancellation and rejects subsequent delivery for that identity changes the histories that are possible. So does a choice to leave the result unresolved. Which additional guarantee or cost is acceptable belongs to the service contract.

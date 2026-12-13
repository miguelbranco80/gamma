# What is actually proved when a distributed program type-checks?

Suppose a worker observes a valid authorization, the provider commits a payment, the network loses the reply and another worker takes over. Which proof allows the replacement to act? Which proof says a client eventually gets an answer?

These are readings of the cited papers, including their examples, theorem scope and evaluation. The authors' results were not reproduced locally. The payout interpretations are thought experiments. The [companion study](authorization-and-linear-types.md) covers the type of the authorization itself.

## Disel — which protocols may this program participate in?

Sergey, Wilcox and Tatlock, [*Programming and Proving with Distributed Protocols*](https://homes.cs.washington.edu/~ztatlock/pubs/diesel-sergey-popl18.pdf), POPL 2018, §§2–5.

A protocol describes legal changes to local state and messages in transit. A program for a node gets a Hoare type specifying what must hold before it runs and what follows if it returns. Other nodes act between steps. The logic therefore accounts for interference. A fact the node can safely carry forward has to survive the actions allowed to others.

Three layers of the two-phase commit example are particularly revealing.

1. Local send and receive transitions describe the rounds. Their coherence conditions rule out malformed combinations.
2. An inductive invariant relates coordinator phase, participant phases and logs, including intermediate rounds. From it one can read off log agreement when the coordinator returns to its initial phase.
3. A separate query protocol may answer about the log. A *send hook* adds a condition connecting that answer to the sender's state in the commit protocol. This permits reuse of a generic query implementation.

Theorem 3.8 gives soundness relative to the logic's semantics. Nontermination is possible. Section 5 describes trusted OCaml primitives and the gap between this semantics and execution. Table 1 lists 35 lines of coordinator code, 236 of definitions/specifications and 440 of proofs, with the global invariant accounted for separately.

**Payout interpretation.** A typed response saying “I found receipt R” becomes useful only through a rule connecting the responder to ledger state. A hook illustrates how to state that link. A caller cannot impose it on an unverified remote server. “A receipt has been committed” can be stable even when “the key is still cached” is unstable.

## Perennial — what does a process inherit after a crash?

Chajed et al., [*Verifying Concurrent, Crash-Safe Systems with Perennial*](https://6826.csail.mit.edu/2019/papers/perennial.pdf), SOSP 2019, §§3–5, 7–8.

In the replicated disk example a crash can occur after one disk changes. During recovery the implementation may complete the interrupted write. Figure 6 places the corresponding abstract write during recovery, before the abstract crash. Forcing every interrupted call to count as either completed before the crash or discarded outright would miss the argument.

| Device in the proof | Problem it addresses |
|---|---|
| Versioned state | Volatile permissions refer to a generation. A proof for the next generation cannot use the old thread's memory ownership. |
| Recovery lease | The crash invariant retains a master resource. A running thread can temporarily obtain exclusive access. Recovery can regain access after a crash even if the thread died inside a critical section. |
| Recovery helping | Evidence in the crash invariant permits recovery to complete an outstanding abstract operation on the interrupted thread's behalf. |

Theorem 2 connects operation and recovery proofs by forward simulation. The Goose translation from a subset of Go is trusted. The application example is a concurrent mail server. The recovery lease is a logical resource. No wall clock appears in the reason it becomes possible to recover.

**Payout interpretation.** A database can transfer responsibility for finding the outcome. Recovery of that database cannot complete an independent bank's transaction by copying a second disk. A worker that merely paused can also resume. A proof that all threads of a crashed machine vanished does not cover that execution.

## Grove — which facts can be sent again?

Sharma et al., [*Grove*](https://pdos.csail.mit.edu/papers/grove%3Asosp23.pdf), SOSP 2023, §§3–6. Grove builds on Perennial and Iris. Its vKV case study includes a lock service and a bank application built over verified services.

Section 3.3 gives a particularly useful restriction. The ordinary RPC rule needs a **duplicable precondition** because retransmissions may invoke the handler repeatedly. For replication, knowledge of the operation at a given log position can be shared. Exclusive permission to apply that operation once cannot be handed to every copy. The exactly-once library is a separate verified component.

Section 3.4 uses a different kind of lease. Its invariant protects a promise about the current configuration epoch until expiry. A node obtains bounds containing the current time. Using the protected resource entails an atomic-step discipline. Even the read protocol has to address two dangers separately, returning stale data and returning a value that might subsequently be rolled back.

Adding leases changed how the configuration service established epoch ownership. The replication and reconfiguration argument survived, with an additional argument for reads (§5.2). Figure 10 reports 2,435 verified Go lines and 28,077 lines of specifications and proofs. The bank's top-level specification occupies 52 lines. Network and filesystem libraries are trusted. The paper explicitly excludes liveness.

**Payout interpretation.** Two copies of a request may describe the same immutable operation. The ledger needs its own reason to apply it once. The premise “the worker checked the time” is weaker than “the provider will refuse to accept a late copy.” A time check before an arbitrary pause cannot establish the latter.

## TLA and Anvil — why does anything happen next?

[Lamport, *Specifying Systems*](https://lamport.azurewebsites.net/tla/book-21-07-04.pdf), especially chapter 8 on fairness and the discussion of TLC, separates a specification of behaviors from a model chosen for checking. A relation between grants and payments fits comfortably in sets and tuples. Restricting the actions that can introduce a grant models an authority boundary. A programming language still needs a way to prevent arbitrary construction in the implementation.

Consider this illustrative fragment. `history` is an append-only sequence of ledger entries, `issued` retains the relevant grant tuples and `keyOf` projects the fields covered by a grant.

```text
Authorized == \A n \in DOMAIN history : keyOf(history[n]) \in issued
Unique     == \A m,n \in DOMAIN history :
                 history[m].op = history[n].op => m = n
Responsive == \A i \in Requests : Eligible(i) ~> Answered(i)
```

The invariants are required in every state. Using a set of payment tuples instead of a sequence would hide two identical postings. The response property says that each occurrence of the premise leads to an answer for that request. An empty eligibility predicate makes it vacuous. A response of “rejected” can satisfy it even on a healthy run. Each requires independent scrutiny.

A behavior can take infinitely many steps that leave the observed variables unchanged. Weak fairness for a particular action rules out neglecting it forever once continuously enabled. Fairness for “some worker runs” can still starve a request. Fairness for a successful outcome may exclude exactly the failure under investigation.

[Sun et al., *Anvil: Verifying Liveness of Cluster Management Controllers*](https://www.usenix.org/system/files/osdi24-sun-xudong.pdf), OSDI 2024, §§3–6, is a useful counterpoint to the safety results. A stable desired state should eventually be matched and stay matched. The developers prove conformance of executable Rust reconciliation logic to its model. A temporal embedding in Verus lets them separately prove progress in a stable environment and eventual stability under environmental assumptions. The model permits an arbitrary finite number of faults and uses weak fairness, including for an action disabling faults. Interference from other controllers requires explicit conditions too.

The trust boundary includes the temporal embedding, environment, external API specifications and toolchain. Table 1 separates the model, conformance proof, liveness work and trusted wrappers. For FluentBit the reported proof columns include 201 lines for conformance and 7,079 for liveness. This split is specific to that controller.

**Payout interpretation.** A stable desired configuration can be re-established repeatedly. A duplicate irreversible payment cannot be repaired by eventually having the correct displayed balance. A safety condition must hold through the entire faulty prefix. Progress may be conditional on recovery. Even eventual recovery cannot promise a six-day window was met.

## Reading a verification claim

| Evidence | Question answered | What must still be read |
|---|---|---|
| Resource typing | Can this term consume the wrong indexed value or duplicate a linear binding? | Constructors, erasure, deserialization and trusted operations |
| Inductive invariant | Is this predicate true initially and preserved by every permitted step? | Whether the predicate implies the intended promise and the step relation includes recovery |
| TLC exploration | Is there a counterexample in this model under these settings? | Domains, bounds, abstraction, completeness of the run, fairness and reachability of positive cases |
| Deductive proof | Does the theorem follow under its hypotheses? | The statement, axioms, semantics and correspondence to running code |
| Trace validation | Is this observation compatible with some behavior? | Lost distinctions in the [projection](evolution-and-identity.md#3-who-checks-the-specification) |
| Liveness proof | What must eventually happen in every admitted behavior? | Which executions fairness and fault assumptions removed |

Tool names alone do not identify the result. The [TLAPS site for 1.4.5](https://proofs.tlapl.us/doc/web/content/Home.html) describes limits on temporal reasoning. The [proof manager repository](https://github.com/tlaplus/tlapm) also describes a propositional temporal backend. A proof claim needs the precise obligations, build and backends that discharged them. Anvil's proof uses Verus. A TLC run, a checked inductive proof and a checked temporal theorem are three distinct pieces of evidence.

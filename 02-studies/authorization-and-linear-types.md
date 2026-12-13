# What does it mean to authorize a payment once?

A buyer authorizes 100. A merchant charges 110, charges 100 twice, or sends 100 once and never hears back. Those are three different failures. A fourth is more subtle. Two buyers both authorized 100 and the merchant swapped their receipts.

This reading follows one relation through type theory, resource protocols and communication. The signatures below are explanatory notation. No compiler, proof assistant or third-party artifact was run for this study.

## 1. A type can remember which value it describes

In the [Lean reference on functions](https://lean-lang.org/doc/reference/latest/Terms/Function-Types/) and [Dependent Type Theory](https://lean-lang.org/theorem_proving_in_lean4/Dependent-Type-Theory/), the essential step is naming a parameter in the type of what comes next.

```text
verify  : (i : Intent) → Bytes → Invalid + Approval(i)
read    : Bytes → Invalid + (Σ i : Intent, Approval(i))
forward : (i : Intent) → Approval(i) → Request(i)
```

With `verify` the caller picks the intent. With `read` the decoder returns a pair whose second component is about the first. A caller expecting Alice's approval still has to compare the returned intent with Alice's. A successful comparison can supply equality evidence, allowing the code to treat the two indices as one. The choice of who supplies the value determines who owes the comparison.

Three details matter when reading these signatures.

- **What counts as the same?** If the index is only the amount, the swapped receipts fit perfectly. An index containing a scoped operation ID distinguishes two instances with identical amounts, provided that IDs themselves are assigned consistently.
- **Which equalities are automatic?** In [Lean's recursive addition example](https://lean-lang.org/theorem_proving_in_lean4/Induction-and-Recursion/), `add m 0` reduces to `m`. Showing `add 0 n = n` for unknown `n` takes induction with that definition. A library lemma can hide the work. The same distinction arises between reusing a stored key and proving that a new encoder reproduces it for every old input.
- **What is evidence?** [Propositions and Proofs](https://lean-lang.org/theorem_proving_in_lean4/Propositions-and-Proofs/) explains why Lean treats proofs of the same proposition as equal. An approver's identity and receipt bytes belong in data when later computation must tell them apart. A proof can establish a relationship among those data. The claim that some receipt exists is a poor interface for returning it to a customer.

An indexed constructor can restrict which combinations of fields a program may assemble. Its meaning still depends on which modules can construct it. A public function of type `(i : Intent) → Approval(i)` makes the index easy to satisfy for any intent whatsoever.

## 2. Using a value once is a separate judgment

[Brady, *Idris 2: Quantitative Type Theory in Practice*](https://drops.dagstuhl.de/storage/00lipics/lipics-vol194-ecoop2021/LIPIcs.ECOOP.2021.9/LIPIcs.ECOOP.2021.9.pdf), §§3–5, gives a concrete combination of dependency and linearity. The [multiplicities tutorial](https://idris2.readthedocs.io/en/latest/tutorial/multiplicities.html) explains the surface rules.

| Quantity on a binding | Computational role | Example in a protocol |
|---|---|---|
| 0 | Erased, available to the type checker | A redundant index derivable from stored data |
| 1 | Use exactly once | The right to advance this instance from its present phase |
| Unrestricted | May reuse or ignore | A copyable receipt or request description |

A once-used input may be mentioned in many types. Conversely, passing an ordinary value to a function that uses its argument once says nothing about copies already held by the caller. A resource API has to control introduction and every handoff.

### Where the machinery goes

In Brady's ATM example (§4.3), checking a PIN consumes the current machine reference. The answer selects the state of the replacement. Dispensing cash requires a successful session. The programmer inspects an ordinary answer and obtains the corresponding linear reference. This is a dependent pair with different usage rules for its fields.

For two fixed outcomes, an ordinary sum with a distinct payload per case also expresses that interface. The dependent formulation becomes more interesting when a library abstracts over the answer and the function mapping answers to protocols. Section 5 applies this idea to channels whose remaining actions depend on a message. The example assumes total processes and successful communication. The author explicitly sets aside malformed messages and timeouts. Those exclusions matter for the bank example.

There is a cost below the example. Section 4.2 builds a sequencing operation whose continuation accepts its input at the quantity promised by the preceding action. A generic callback entitled to run twice cannot safely capture a once-only permission. In a durable system a repeated invocation after restart raises another problem entirely. The type checker saw one invocation each time.

[Idris's totality discussion](https://idris2.readthedocs.io/en/latest/tutorial/theorems.html) also separates executable definitions from trustworthy proofs. An endlessly recursive function with an impossible result type supplies no terminating evidence. Total termination of a *single decision* remains compatible with a service accepting new events indefinitely.

## 3. The wrong amount and the duplicate already have a joint treatment

[Baltazar, Mostrous and Vasconcelos, *Linearly Refined Session Types*](https://arxiv.org/pdf/1211.4099), §§1–4, put a client, store and bank in a process calculus. A client introduces permission to charge a particular card and amount. The bank consumes matching permission. Ordinary session structure alone accommodates a store sending different data.

The two faulty stores fail for different reasons. Changing an argument breaks agreement between the endpoints' refinements. Forking two charges requires dividing the typing context between the threads. One permission cannot appear in both halves. Granting two matching permissions makes that split possible. Counting permissions and comparing values are independently necessary.

Theorems 5 and 6 concern preservation and safety of assertions under the paper's typing conditions. The logic takes the introduction of permission as given. It has no provider retention interval or durable recovery record. The paper leaves decidable checking as future work.

## 4. What changes when a reply can be lost?

Consider the following thought experiment. The bank applied the mutation. Its reply vanished. The caller restarted from the last committed row.

| Meaning assigned to one permission | What the caller can do after recovery | Remaining question |
|---|---|---|
| Send one packet | Stop or obtain fresh permission | Did the first packet arrive? |
| Create one logical operation | Continue looking up or retrying that operation under the agreed protocol | Does the bank still recognize it? |
| Settle once in the bank's ledger | Rely on a transition enforced at the ledger | Who controls or verifies that transition? |

Even perfect checking of the first two interfaces leaves two possible bank histories after silence. [RIFL and the request identity literature](evolution-and-identity.md#2-what-does-an-identity-identify) describe the additional completion records and retention rules that make the histories distinguishable. An equality about a key can survive longer than the record it names.

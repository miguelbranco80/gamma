# Which part of a verifier can a solver supply?

Comparative reading, 19 December 2026. The small examples here are worked arguments on paper. The figures linked at the end come from earlier Gamma experiments.

There are three programs involved in checking a loop. One actually executes. A second describes the states and transitions relevant to the question. A third constructs a mathematical argument about the second. A better third program can still give a perfectly convincing answer about a mistaken second program.

## From an expression to a question

Consider a signed integer `d`. The program returns a fallback on zero, otherwise it divides 120 by `d`. Moving the division into a temporary evaluated before the branch changes what must be shown.

| Evaluation order | Condition where division occurs | Requirement for this division |
| --- | --- | --- |
| Check for zero, divide in the other branch | `d ≠ 0` | `d ≠ 0 ⇒ d ≠ 0` |
| Divide, then choose which result to report | `true` | `d ≠ 0` |

The [Why3 verification condition generator, section 8](https://why3.org/doc/vcgen.html) describes the weakest precondition calculation that turns a desired result into obligations on earlier expressions. The rules depend on the language semantics. With several sequential choices, naive substitution can duplicate the entire downstream condition at every fork. Its strongest postcondition option shares intermediate results at joins. The choice changes the size of the formula, even when the desired theorem stays fixed.

In a handler which eventually writes a record, the destination validator may establish `d ≠ 0` **after** the division. That is adequate for the next reader. It cannot justify performing the earlier division. This distinction also applies to a transaction which would roll back on an exception. The fact that all committed records are valid leaves the exception question unanswered.

## From a guessed fact to a theorem

Consider a variable `n` initialized to 1. If `n < 5` the loop can increment it. If `n = 5` it exits. There may be any number of steps that leave `n` unchanged.

The guess `n ≤ 4` fails on the step from 4 to 5. The guess `n ≤ 5` survives. No execution count occurs in this argument. Flanagan and Leino's [Houdini](https://cormacflanagan.com/papers/fme01.pdf) starts with many guesses together. If one depends on another that is subsequently refuted, the reasoning has to be repeated with weaker assumptions. Finiteness of the candidate set bounds removal of guesses. It does not imply that the available vocabulary contains a sufficient invariant. The paper also describes limitations of the underlying ESC/Java checker. The elimination procedure is separable from that checker.

Suppose `q` counts committed requests and starts at 1. In the original loop, exactly the increment steps issue another request. If one retry accidentally resets `n` to 1, the bound on `n` can still hold. The needed invariant is relational, `n = q`. An observer that derives `q` by reading `n` would miss the mistake. Counting the issued commands independently makes this a meaningful comparison.

## From a safety property to a search for an invariant

A different formulation gives the solver the relation to be discovered. In the following constrained Horn clauses, `R` can denote a superset of the reachable pairs. Variables are universally quantified. The last clause is an integrity constraint.

```text
R(1, 1)
R(n, q) and n < 5    -> R(n + 1, q + 1)
R(n, q)              -> R(n, q)
R(n, q) and q > 5    -> false
```

One solution interprets `R(n,q)` as `1 ≤ n ≤ 5 ∧ n = q`. Substituting this formula proves each clause directly. With an unconditional reset to 1 instead of the increment, the system admits a derivation of `R(1,6)`. That conflicts with the last clause. An executable program with a narrower delivery protocol might still exclude the derivation.

Gurfinkel's [Program Verification with Constrained Horn Clauses](https://link.springer.com/chapter/10.1007/978-3-031-13185-1_2) describes solutions, refutations and Spacer's search for a derivation of false. Failure to find a bounded derivation can yield information about why that depth fails. A solution can cover unbounded execution lengths. The general procedure can also continue indefinitely.

**Query polarity matters.** The [Z3 fixed point interface](https://microsoft.github.io/z3guide/docs/fixedpoints/syntax/) supports distinct questions. The [Spacer guide](https://microsoft.github.io/z3guide/docs/fixedpoints/engineforpdr/) describes the property-directed engine.

| Question sent | Meaning of a positive satisfiability answer |
| --- | --- |
| First-order formula `R̂ ∧ step ∧ ¬R̂′` for a particular candidate `R̂` | There is a counterexample to preservation, possibly from an unreachable state |
| Fixed point query asking whether a derived `Bad` relation is nonempty | An encoded error can be derived |
| Satisfiability of the Horn clauses including the constraint forbidding `Bad` | A model exists that excludes the encoded error |

A report containing only the word `sat` loses the most important information. A model of an invariant can be checked by substitution. A concrete counterexample to the application requires a path beginning at an admitted start.

## From a control graph to executable behavior

In [counterexample-guided abstraction refinement](https://www.cs.cmu.edu/~emc/papers/Papers%20In%20Refereed%20Journals/Counterexample-guided%20abstraction%20refinement.pdf), Clarke et al. distinguish an abstract path with a concrete counterpart from one introduced by merging states. Their analysis of finite paths locates the first impossible prefix. Their separate treatment of loops matters for temporal properties. Executing a prefix and one traversal of a cycle gives no assurance that the cycle can repeat forever.

Suppose a graph contains two edges, `Awaiting → HaveReceipt` and `HaveReceipt → Failed`. One requires a positive answer and the other a negative answer from the **same** saved receipt. Either edge can make sense locally. Joining them needs an equality on the saved value. A solver can reject the entire sequence if the encoding covers all concrete realizations. Trying three answers in a simulator and seeing none follow the sequence is weaker evidence.

The [TLA+ tool descriptions](https://lamport.azurewebsites.net/tla/tools.html) distinguish explicit-state checking with TLC, symbolic bounded checking and invariant checking with Apalache, and deductive proof with TLAPS. Checking a given invariant by induction and discovering a sufficient invariant are separate tasks. A completed finite exploration is exhaustive for the specified finite model. Transferring a result to a different system requires an argument relating the two.

## Which semantics did the proof check?

| Approach | What gets connected | Residual obligation |
| --- | --- | --- |
| [CompCert, manual section 1](https://compcert.org/man/manual001.html) | A general semantic preservation theorem between specified source and target languages | Identify exactly where the theorem starts and ends, and what the allowed behavior relation permits |
| [Alive2](https://web.ist.utl.pt/nuno.lopes/pubs/alive2-pldi21.pdf) | A particular pair of LLVM IR functions under the encoded semantics and resource bounds | Effects outside the supported fragment and behavior beyond unrolling limits |
| [Validating a Lean proof](https://lean-lang.org/doc/reference/latest/ValidatingProofs/) | An elaborated theorem statement and a proof relative to its definitions, imports and axioms | Check that the statement, definitions and trusted assumptions are the intended ones |

The direction of the implication matters. CompCert permits some more-defined target behavior in place of source undefined behavior. A transactional language may instead make failure, rollback and the resulting outstanding work observable. Erasing a failing calculation in that setting can change which calls are made. Alive2 illustrates how translation validation can check a particular transformation without a proof of the entire compiler. Its LLVM semantics do not define a transactional language.

## Two independent checks in the existing experiments

- [A receipt from the wrong wait](../journal/2026-12-18-a-receipt-from-the-wrong-wait.md) describes a deliberately faulty lowering. All 28 assignment comparisons succeeded because both sides inherited the wrong machine. A check with access to the original task detected the change.
- [What the customer saw](../journal/2026-12-18-what-the-customer-saw.md) describes a fee subtraction changed to addition in the solver. If the test domain fixes the fee at zero, agreement on that domain misses the change.

These are different failure modes. The first shares the wrong input between checks. The second compares the right expressions on too few inputs.

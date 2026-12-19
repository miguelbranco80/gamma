# Which program did we check?

[Design overview](README.md) · Proposed semantics and acceptance criteria. All names in code blocks on this page are notation for the verifier unless marked as Gamma.

I would make the next compiler change a **smaller interface between existing components**. Give the runtime, model generator and proof generator a precise account of an attempted decision. Make a separate validator responsible for checking correspondence with the input program. An independent policy can then ask questions about committed work.

Here is the smallest reason to care. Both handlers below always commit states in which the stored result is a valid integer. One can fail before getting there.

```text
A   if d == 0 then return 0 else return 120 / d
B   let v = 120 / d in if d == 0 then return 0 else return v
```

At `d = 0`, A returns 0. B fails. A relation containing only successful paths could establish “every returned value is valid” for both. It must also account for the **attempt** that produced no value.

## Existing parts worth keeping

| Today | New responsibility |
| --- | --- |
| [Task lowering check](../../compiler/src/task/check.rs) recognizes the generated checkpoint machine while the original task exists | Keep both descriptions until waits, live bindings, interrupt handlers and return values correspond |
| [Typed decision tree](../../compiler/src/decision.rs) keeps sequential steps, borrow branches, cases and exits. Pure expressions still refer to checked syntax | Give every evaluation and every exit an explicit rule and a stable origin inside this build |
| [Structural validation](../../compiler/src/decision/validate.rs) checks the plan against source declarations | Require coverage in both directions including generated reactions, projections, validators and exceptional exits |
| [TypeScript readback](../../compiler/src/codegen_ts/readback.rs) checks pieces of emitted text with a restricted reader | Check the final assembled artifact and imports in a supported subset, or expose the remaining backend trust |
| [Runtime arithmetic](../../runtime/src/arithmetic.ts) and [protocol validation](../../runtime/src/protocol.ts) implement observable restrictions | Put the mathematical domain and check order in the language and runtime contract. Test the libraries against it separately |

None of these checks establishes that an arbitrary JavaScript host follows the protocol.

## 1. Choose a reaction

A **decision** is one run of a handler, initializer, task continuation or migration on already identified inputs. A **transaction** can run several decisions. A **history** can contain many transactions and things that happen outside them.

```text
Select(program, state tag, channel, event tag)
    = Handle(reaction) | Defer | Ignore(explicit or scoped) | Invalid

Decide(reaction, bindings, sample, allocation state)
    = Propose(destination, entered, commands, resources, allocation state')
    | Fail(site, cause, attempted prefix)
```

The surrounding runtime handles a duplicate, terminal delivery, wrong channel, invalid payload and stale claim before invoking a handler when the profile requires it. Selection covers the whole input alphabet, including the language's default treatment of out-of-scope replies. `Ignore` is different from running code that decides to stay. Keep the difference in the explanation even when an existing API returns the same result for both.

Bindings consist of immutable context, the saved state or task frame, the actual event and, where required, the original matched request or queued work. The clock is a value supplied by the transaction. Allocation is explicit so newly allocated attempt identities can be fresh without depending on a hidden global. A choice made by a service belongs to an input, never to a pure helper. The same inputs and allocation state must determine a unique result or a stated absence of support.

A decision produces ordered commands in each observable stream. Record source evaluation order separately from dispatch order. Two sends evaluated left to right can be handed to adapters concurrently. A `reply` to a local task has a different commit rule from an external `send`. A post-commit notification has a different failure mode from either.

## 2. Evaluate in order

A site identifies a module revision, declaration, reaction, position in the syntax tree and expansion path through helpers. A call path distinguishes two uses of the same division. Branch identifiers distinguish two closes on one source line. A site can occur many times in a trace. Use a separate occurrence number there. Source coordinates remain the human diagnostic. They are poor primary keys for proofs.

The proposed verifier traverses the checked tree in evaluation order, carrying an environment, a path condition `P` and a list of proposed actions. At each possibly partial operation, ask the question **before** assuming its success.

```text
primitive f(values) at site i
    require     P ⇒ Defined_f(values)
    failure     P ∧ ¬Defined_f(values)  → Fail(i, cause)
    continue    P ∧ Defined_f(values)   with result f(values)

if c then a else b
    evaluate c first, including its failures
    visit a under P_after_c ∧ c
    visit b under P_after_c ∧ ¬c
```

- Evaluate operands and fields in the specified order, once. Split `&&` and `||` at the left result. Never use a later operand to prove an earlier operand safe.
- A `let` binds a fresh value after its initializer and any checked refinement. Preserve shadowing by binding identity. When creating a send, all argument reads refer to the old bindings even if the resulting attempt shadows one. An allocator failure also has a place in the order.
- Resolve argument positions once. Record the order of actual evaluations including the payload, timeout, cutoff and any inserted checks. The [TS emitter](../../compiler/src/codegen_ts.rs) groups payload fields separately from timeout and cutoff. If an alternative orders two possibly failing arguments differently, require a proof the outcomes agree, or reject that translation. Do not silently choose a more convenient order for the solver.
- A case tests its tag once. The payload exists only on the matching branch. A borrowing match returns to the enclosing sequence. A consuming match must account for all obligations on each committing branch.
- A helper uses these same rules with parameter bindings. A pure helper can fail. Sharing its successful value across callers requires the same arguments, preconditions and semantics. A recursive or foreign computation without a checked summary leaves its dependent obligations open.
- Check field updates against the intended record and preserve untouched fields. Distinguish omission, `None` and a value with a default representation. Validate destinations after evaluating proposed work. A later check cannot remove an earlier failure.

**Compatibility choice.** Initially pin the current backend's observed order in a versioned evaluation contract and compare it with the checked source. Any unspecified source order with an observable disagreement is an open language decision. The long-term contract should be stated independently of the emitter. This matters even when the two orderings produce the same final data on successful runs.

### Data domains

For the current numeric profile let `M = 2^53 − 1`. A signed value is in `[−M,M]`. Natural values require the appropriate nonnegative domain. Apply the actual declared type and validators to clocks and durations. A supplied instant does not imply that adding six days is valid.

Compute each arithmetic result over mathematical integers, reject out-of-range intermediates, and define division by `b ≠ 0` as `sign(a) × sign(b) × floor(abs(a) / abs(b))`. Thus `−5 / 2 = −2`. A backend with a different negative division convention must translate this rule. At `x = M`, `(x + 1) − 1` fails even though the simplified term `x` is representable.

Strings need a named alphabet, concatenation, equality and representation at every crossing. An unbounded mathematical sequence suffices for some equality questions. It cannot establish allocation success, byte limits, Unicode normalization or retention by a particular store. A serialization proof needs a round trip over the admitted subset, including keys, optional tags and sealed values. Report the subset whenever it is narrower than the runtime's.

### Resource accounting

Keep the current linear checker as the first line of defense. For an identity-sensitive claim, attach a logical origin to each acquisition. Follow it through constructors, moves, borrows and persisted slots. An origin can be a fresh occurrence paired with a stable business key. Two acquisitions of the same key are two occurrences unless a protocol forbids that.

```text
before ⊎ acquired = persisted ⊎ transferred ⊎ closed
```

This is equality of multisets of **origins** with disjoint ownership of each live occurrence. A borrow adds no owner. A release needs the authorization required for that origin. A stop with a live obligation requires an explicit durable successor. On rollback the old allocation and owners survive. A separate rule is needed for entry through recovery or migration. For example, another handle of the right type may balance a count without justifying closure of a particular job.

Maintain three separate questions. Is every resource used according to the linear type rules? Does the receipt match the request and resource being closed? Did the issuer actually authorize the represented work? The first can be local. The second needs correlation. The third depends on the issuer's contract.

## 3. Check the attempted transaction

A proposed transition is still private. A state validator, an enforceable rule, a deferred replay or a resumed task can refuse it. Record three distinct outcomes of a predicate.

| Evaluation | Meaning | Valid deduction |
| --- | --- | --- |
| Evaluates to true | This check permits continuation | Use the predicate on the success path |
| Evaluates to false | Refusal by this rule | Keep the refusal reachable unless the preceding domain rules it out |
| Evaluation fails | The rule itself could not decide | Keep a separate computation failure at its site |

A service can reject invalid caller data intentionally. A program emitting a command that always violates its own guard is usually broken. Classify by the declared admission boundary. A caller's malformed message belongs in a robustness check. An admitted message leading to an invalid destination belongs in the program's safety check. A successful proof that **no invalid command commits** can coexist with a witness that **no valid request can make progress**.

A failed transaction discards proposed state, outgoing intents, local answers and observer updates to the committed history. The failure stays in the history of attempts. A remote effect committed before the transaction is untouched. A notification error after the transaction is a new observation, with the committed changes intact.

## 4. Validate the connections

The proof target is the meaning of the versioned core. The path to that target is part of the result.

| Boundary | Acceptance condition | Mutation that must break it |
| --- | --- | --- |
| Checked source → decisions | Every source reaction and default has its exact selection rule and ordered evaluation tree. Every generated action has a source or a named language rule | Move a division before its guard |
| Task → checkpoints | Every named wait saves required bindings, accepts the right replies, reconstructs the continuation and handles interruption | Bind a result from the previous wait |
| Decisions → executable | Per input and allocation, equal destination, commands, ownership, failure site and evaluation order up to justified invisible steps | Change only the generated amount or `entered` bit |
| Decisions → proof formulas | Every site and outcome is represented. The checked encoding has the claimed direction of approximation | Omit the failing branch or assume a future validator |
| Transactions → finite model | Each legal step maps to an allowed path with matching relevant observations. State which converse, if any, holds | Model two queued approvals as a set |

Start with a syntax-directed validator for a small, deliberately unoptimized output grammar. Reconstruct its rules from the actual artifact using a reader independent of the writer. Pair source and target subtrees by checked structure, binding identities and literal contents. Count unmatched nodes in **both** directions. A map emitted by the compiler can suggest pairings. It cannot certify its own completeness. Check the selected entry point, linked helpers, imported modules, event dispatch and runtime ABI as well as individual expressions. An unrecognized construct leaves a named gap.

For a future optimized backend, require local equivalence arguments for changed subtrees or validate the particular translation separately. [CompCert and Alive2](../../02-studies/verifying-translations-and-loops.md#which-semantics-did-the-proof-check) illustrate the two scales of argument. Using one trusted reference evaluator for this small language is a defensible first release if the native backend stays explicitly conditional. Comparing two executions on a sample is valuable regression evidence. It is weaker than equivalence for all inputs.

**Trust that remains.** A reader starting at the parsed, checked source still trusts parsing, name resolution and the interpretation of declarations. A validated TS artifact still relies on its execution environment and imported implementations. A proved Lean lemma about the arithmetic rules still needs a connection to the emitted equations. Show those dependencies next to the claim.

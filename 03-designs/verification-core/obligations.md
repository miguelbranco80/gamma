# One algorithm for safety questions

[Design overview](README.md) · The [prototype](../../compiler/bin/core/questions.mjs) uses the shared [induction algorithm](../../compiler/bin/model/relations.mjs) and [checks the result separately](../../compiler/bin/core/proof.mjs). The mathematical rules below are the design target. For a compound expression the prototype conservatively uses the admitted inputs and branch guard. It does not assume a sibling calculation succeeded.

For every question, record **where to check it**, **which inputs count**, **what must hold** and **which evidence would answer it**. For a division, the property is definedness. At a payment issue, it might be a bound on the observer's count. At a Writer reply, it might be agreement with the original ticket. Changing the question should not require a new interpretation of the program.

## What comes for free?

| Origin | Example | Default treatment |
| --- | --- | --- |
| Language | An evaluated division must have a nonzero divisor. A linear value must be accounted for | Generate for every applicable construct |
| Runtime interface | A reply must correspond to a live request. A timer must be eligible. A local transfer must keep its route | Instantiate the runtime rules and check what the program supplies |
| Existing declarations | A command satisfies its guard. The machine's public view satisfies an invariant. A selected witness can occur | Compile the declaration into a question and report if the premise never occurs |
| Comparison requested by the reviewer | A refactor preserves all published outcomes on a shared input | Run two instances with an explicit relation between inputs and observations |
| Business choice | Five attempts are allowed. A receipt must include currency. A held edit counts as saved | Requires independent intent, an accepted prior release or a declared protocol |

A discovered regularity such as “all observed writes use this field” is a candidate. Show an example of breaking it and ask whether it matters. Silently promoting it to a requirement would make a buggy first release its own specification.

## 1. Construct the domain once

Start with [the attempted decision](decisions.md) and [the runtime's allowed transactions](runtime.md). Let `Entry_k` denote each supported way of reaching an initial configuration. Classify them separately.

- **Fresh.** Raw context and initializer arguments, actual validators, order of checks, allocation and the possibility that initialization itself fails.
- **Recovered.** A saved configuration with durable work, counters, identities, queued data and schema. A proof from fresh start extends to recovery only through the applicable recovery relation. A manually restored snapshot needs a separate premise.
- **Migrated.** An old reachable state related to the new configuration, including prior observer history. A reset display counter cannot reset the count of earlier committed commands.
- **Composed.** Initial relationships among callers, queue, worker and recipient. State which identities are shared, which are distinct and which combinations admit no launch.

Subsequent inputs have their own admission conditions. Bind a reply to the request persisted for **that attempt**, a deferred event to its original data and a waiting continuation to its saved frame. At a later event use a fresh value satisfying that event's validator. Do not accidentally reuse the launch argument. Make every assumption carry its origin, time of establishment, lifetime and scope.

Maintain three sets of information with different permissions.

| What we know | Safe use |
| --- | --- |
| Exact expression or checked overapproximation of all admitted values | Prove exclusion or safety over the superset. A satisfying point still needs a concrete check |
| Concrete value accepted by the executable boundary | Seed examples, follow paths and show existence at that boundary |
| Guessed predicate, test value or incomplete range | Guide search only until independently checked |

If an unsupported guard can produce either Boolean, include both successors for a safety proof. If evaluating it can fail, include that outcome as well. Forgetting the value is safe only when every possible value, effect and failure still has a representation. A missing transition, omitted computation or unknown effect blocks dependent claims.

**Nonemptiness has its own result.** Ask separately whether there is a raw input, an admitted input, a successful initial commit and a reachable trigger for each promise. An unsatisfiable exact admission formula means “no legal input”. A satisfiable overapproximation gives a possible start. An empty sample supplies no conclusion. Keep a mathematical proof of an implication with an impossible premise, mark it vacuous, and require independent reachability where the review expects a live service.

## 2. Compile questions into obligations

Take the product of the program and the [selected observations](observers.md). Use cut points at committed configurations and at private intermediate positions when a group contains replay or nested decisions. An intermediate point carries the original snapshot for rollback. Keep a partial evaluation site before a throw or a refusal. A finite set of control positions suffices for the initial fragment. Data and history summaries need not be finite.

Use the following notation for a question at point `p`.

```text
I_p(z)       proposed facts about configuration z at p
T_pq(z,u,w)  one allowed step to q and configuration w, choice u
At_i(z,u)    exact prefix up to site i, including earlier successful checks
Good_i(z,u)  what must hold before executing site i
```

The following formulas are **bad cases**. A solver result of `unsat` excludes that case under the stated domain and encoding.

```text
entry       Entry_k(z) ∧ ¬I_start(k)(z)
preserve    I_p(z) ∧ T_pq(z,u,w) ∧ ¬I_q(w)
site        I_p(z) ∧ At_i(z,u) ∧ ¬Good_i(z,u)
published   I_p(z) ∧ Publish(z,u,w) ∧ ¬Property(w)
```

Check every entry, every edge and every relevant site, including initial and terminal positions. A property of the initial configuration also needs its own base check. A property of attempts uses the attempted prefix. A property of public observations uses the appropriate publication boundary. A rollback edge preserves the old committed history while it may advance the history of attempts. In a large expression graph, share the prefixes and bind intermediate results once.

The soundness argument is induction on execution length. Every legal entry satisfies its facts. The preservation checks extend them to the next configuration, whatever the input. The site checks apply the established facts where the operation actually runs. This proves a universal result for covered executions of unbounded length. It does not decide every possible safety question. A useful invariant might be missing, a theory may be unsupported, or a solver may run out of time.

## 3. Search for the facts, then check them

Start with inexpensive, general candidates generated from type bounds, literal comparisons, equality between bindings, assigned expressions, constructor tags, immutable fields, command counts, queue positions and conservation of identities. Permit relations between a saved value and a separately updated observer. Compute closure by control-flow components, using the same transition definitions throughout.

```text
candidates[p] := finite proposals at p
repeat
    for every entry and incoming transition to p:
        test each candidate at p against current predecessor conjunctions
        remove candidates that fail or cannot be justified within the search
        revisit all dependents when a conjunction becomes weaker
until stable or out of budget

rebuild the complete obligation set from the checked program
validate the surviving conjunction from scratch
ask the original questions, with validated facts only
```

This is the [Houdini idea](../../02-studies/verifying-translations-and-loops.md#from-a-guessed-fact-to-a-theorem). A false candidate can prop up several others until it is removed. Rechecking the full conjunction without assuming any of its claims at entry prevents mutually supporting mistakes. Finite removal bounds this search given per-query limits. If the search stops early, a checked subset can still be useful.

For difficult components, give a Horn-clause solver the same entry and transition clauses and ask for a stronger predicate at each point. Substitute a returned solution into the original obligations. A derivation of a bad predicate is a path candidate. Keep the [query convention](../../02-studies/verifying-translations-and-loops.md#from-a-safety-property-to-a-search-for-an-invariant) with the result. A first-order violation formula, a query for a reachable relation and a request for a model of all Horn clauses give different meanings to `sat`.

**First target.** Use exact tagged finite data, Boolean logic and linear integer arithmetic with checked bounds. Treat division by a constant with the specified truncation rule. For a variable divisor the zero check can be linear even if the quotient is hard. Forget the quotient conservatively if later use allows it. Split other supported theories into separately checked obligations. Unbounded sequences, nonlinear formulas, strings with representation limits and unsupported foreign effects must not be quietly replaced by a few examples.

The trust boundary for a replayable SMT query includes its encoding and solver. A smaller proof checker could verify selected proof objects or reconstructed derivations later. A second call to the same solver on the same mistranslated formula adds no defense against a bad encoding. For now preserve the exact queries, versions, limits, expected polarity and the map from checked sites to formulas.

## 4. A complete small derivation

Here is a representative program from the [earlier scratch comparison](../../journal/2026-12-19-a-fact-is-not-a-result.md), shown to explain the rules. There is no new execution result here.

```gamma
module Rack
version 1
type Count = Int where self > 4008 && self < 8772
event { Next(Count) Show }
states v1 { Loading(Int) terminal Done(Int) }
machine Rack(lots: Count) {
  init() => enter Loading(lots - 4008)
  state Loading(s) {
    on Next(a) => stay Loading(a - 4008)
    on Show => enter Done(123 / s)
  }
}
```

Every admitted `Count` satisfies `4009 ≤ value ≤ 8771`. The initial subtraction is representable and yields `1 ≤ s ≤ 4763`. Each `Next` overwrites the saved value with another in precisely the same interval. It could arrive zero or a million times. A `Show` in that state therefore evaluates division with a nonzero denominator and a representable quotient. The interval is an inductive invariant. The lower bound 1 alone suffices for the zero check.

| Edit | Where the proof fails | One legal prefix in the mathematical model |
| --- | --- | --- |
| Initialize with `lots − 4009` | Entry | `lots = 4009, Show` |
| Save `a − 4009` | Preservation on a new input | `lots = 4010, Next(4009), Show` |
| Save `s − 1` | Preservation on a loop | `lots = 4009, Next(4010), Show` |
| Require `value > 4 ∧ value < 4` at launch | No launch | None. Report the empty domain |

The third row illustrates the distinction between a failed induction attempt and a program failure. A solver can exhibit `s = 1` as a predecessor. We still have to show how the program got there. Here the launch suffices. If another invariant excluded `s = 1` the candidate could have failed while the program was safe.

## 5. What to do with a countermodel

1. Identify the failing question and the first unsupported implication. Retain the solver's suggested data, equality relationships and order.
2. Ask for a path from a supported entry. Solve the whole sequence with shared symbols for saved values, occurrences, time and external replies. Selecting a fresh value at every use of a stored field invents histories.
3. Replay the candidate at the strongest available boundary. An executable model witness, a generated-runner failure with a scripted service and a recorded recipient effect have different force. State which one occurred.
4. If the full path formula is unsatisfiable **and covers all concrete realizations**, refine the abstraction using the separating constraint. If replay fails for another reason, investigate lowering, observation or environment differences. Leave the question open while the mismatch is unexplained.

Facts about inputs are available to replay as constraints and examples. Replayed traces never narrow a proof domain. A failed search, an absent tool and a timeout have no logical polarity.

## 6. Reuse without circular proofs

Export established implications with the entry class, program and observer identities, profile, dependencies, representation bounds and precise point of validity. A consumer must show it is at that point and its assumptions imply the producer's assumptions. A fact proved only with ordered decision clocks cannot be used with the default clock. A claim that the saved count agrees with the observer after fresh launch cannot seed a migration unless history is preserved.

Within one mutually inductive group, validate initiation and closure of the whole group. Across groups, require a dependency order or form a new joint obligation. Never assume a goal solely because a downstream consumer asked for it. Changing an irrelevant search hint may change the time to discover a proof. It cannot invalidate a still-checkable proof, change the question, or turn “no examples tried” into a pass.

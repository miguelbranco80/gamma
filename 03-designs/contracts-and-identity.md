# What did we approve, and what did we send?

**Next implementation plan · 23 December 2026 · Stage 1 is open.** The [verification rebuild](../04-bench/exp19-rebuild/results.md) finished at [2bc1e46c](https://github.com/miguelbranco80/gamma/tree/2bc1e46c). All five stages below are proposed work. The Gamma snippets are design sketches. Only the linked baseline programs and replay have been run.

[1. Outgoing commands](#1-check-the-commands-a-decision-issues) · [2. Inline contracts](#2-put-local-promises-beside-the-code) · [3. Dependent types](#3-carry-identity-through-interfaces) · [4. Separate proofs](#4-let-difficult-proofs-live-separately) · [5. Evaluation](#5-decide-whether-to-keep-the-design)

**Start with two failing examples.** Give a check access to the saved state and the commands issued by the same decision. Prove that the [workshop](../04-bench/exp19-rebuild/independent/workshop/app.gamma) sends the signed quantity and that the [ferry](../04-bench/exp19-rebuild/independent/ferry/app.gamma) files each lane's actual weight. Keep the current handlers for this first step. Neither case needs dependent types.

## Decision

Keep standalone Gamma, its state machines, linear resources, runtime and [shared verification core](verification-core/adoption.md#decision-authority-22-december-2026). Extend the language in two ways. Contracts can describe a decision's effects. Restricted dependent types let an interface require evidence about a particular value. We can change syntax and rewrite examples freely. There is no compatibility project.

| Where a reader looks | What belongs there |
| --- | --- |
| Function or handler | Local assumptions and guarantees, visible beside the implementation |
| Type or operation signature | A relationship every caller must respect, such as an approval for this revision |
| `.spec.gamma` | Owner requirements that survive implementation changes, including behavior across decisions |
| `.test.gamma` | Particular histories and independent observations of actual execution |
| Proof files | Arguments the automatic checker cannot establish on its own |

Inline and attached claims use the same rules. Write each promise once. Keep `enforce` as an explicit runtime check. Keep the [Advisor](../advisor/README.md) optional. A proposal, a test and a proof have different authority.

The influence from [Rattle's guide](https://github.com/anthropics/rattle/blob/main/rattle/docs/GUIDE.md#contracts) is the separation of a short, visible contract from reusable definitions and proof work. Its [copy program](https://github.com/anthropics/rattle/blob/main/rattle/tests/programs/cat/src/main.rt) connects an I/O history to [what the program must copy](https://github.com/anthropics/rattle/blob/main/rattle/tests/programs/cat/specs/Lib.antt). Gamma already has an observation point at each committed decision. Keep Z3 for symbolic checks, TLA+ for schedules and Lean for selected proofs. Leave unrestricted type families, a new proof assistant and another verification engine out of scope.

## 1. Check the commands a decision issues

After [setup](../04-bench/exp19-rebuild/independent/README.md#setup), run this from the repository root.

```sh
node 04-bench/exp19-rebuild/independent/run.mjs
```

The [driver](../04-bench/exp19-rebuild/independent/run.mjs) deliberately requires the old verdicts. Keep it as the control. Exercise the same edits with additional owner requirements in a separate test. Both rows currently print `only the example failed`.

| Case | Saved decision | Faulty command | Why it passed verification |
| --- | --- | --- | --- |
| Workshop `exact_tail_and_duplicate_release` | 10 pieces, 50 mm left | 1 piece, 1,157 mm left | Both use 1,280 mm |
| Ferry `seal_once` | Port 17, starboard 13 | Port 13, starboard 17 | Both lanes and the total stay within limits |

Expose `issued(operation)` as the ordered sequence of new payloads for that operation in one committed decision. It excludes prior pending rows, transport retries and rolled-back proposals. The [commit checker](../compiler/bin/core/commits.mjs) already sees the saved values. The [request checker](../compiler/bin/core/exchange.mjs) sees the guarded arguments. Join them on the same decision using the [existing observers](../compiler/bin/core/observe.mjs). Include paths with zero commands. `Release` can stay in `Draft` or enter `Printing`, so an effect check must cover both exits. Today's [commit checks](../compiler/README.md#commit-checks) require one destination.

For example, the workshop promise on `Release` in `Draft` could read

```gamma
ensures approved_ticket:
  issued(Printer.ticket) == if before.signed {
    [{ serial: start.serial, pieces: before.pieces, offcut_mm: before.offcut_mm }]
  } else { [] }
```

Keep a separate restriction against issuing from other handlers. This expression only describes a successful release decision. Whether it can commit, whether it eventually runs and what the printer physically produces are separate claims.

**Pass when** both originals prove the new claims, both wrong payloads refute them without relying on the scenario assertions, and the independent SQLite tests still expose the concrete differences. Also reject missing, extra and reordered commands where order matters. Accept an equivalent rewrite using a local variable. Unsupported projections stay open. No application names or field-specific rules in the verifier.

## 2. Put local promises beside the code

Extend the existing [loop contracts](../QUICKSTART.md#a-local-loop) and owner checks to ordinary functions and handlers. Define who must establish each `requires`. An external event cannot silently become impossible because the author added a precondition. Keep the same meaning for `ensures` in either location. Prefer ordinary expressions over a separate `output … otherwise` grammar.

**Pass when** the inline and companion forms both prove the correct program and expose the same fault on the edit. Deleting a pinned requirement must still block CI. A reviewer should be able to explain the local guarantee from the handler alone.

## 3. Carry identity through interfaces

This is the commitment to [restricted dependent types](protocol-core-decision.md#exactly-how-much-dependency-in-b). Use immutable values and checked equality first. In this sketch the state saves `Approved(ticket: Ticket, approval: Approval for ticket)`. The handler can pass both values to the printer.

```gamma
type Ticket { serial: String, revision: Nat, pieces: Quantity, offcut_mm: Nat }
type Approval for ticket: Ticket

external Printer {
  send print(ticket: Ticket, approval: Approval for ticket, timeout: Duration)
    -> Printed | Refused | TimedOut | UncertainCrash
}

state Approved(ticket, approval) {
  on Release
    ensures current_ticket: issued(Printer.print, .ticket) == [ticket]
  {
    send Printer.print(ticket, approval, timeout: 5s)
    enter Printing(ticket)
  }
}
```

Here `.ticket` selects that field from every new payload. The type ties the approval to the supplied ticket. The assertion ties the supplied ticket to the one saved in `Approved`. Sending a different valid pair would satisfy the type alone. A count of one would also miss that substitution.

Only validated inspection can create an approval. Today's `Inspect` carries serial and quantity. A late scan for ten pieces looks identical to a fresh scan after a revision to ten pieces. Carry a fresh revision through inspection, persistence and recovery. Validate incoming evidence and restored associations before giving them a dependent type. Use linearity separately when a right can be consumed only once.

**Pass when** a wrong approval and swapped equal-amount receipts fail at the typed interface, a stale scan fails at admission, and valid matches survive restart. Compare with a sealed approved record to identify where independent values actually need to be joined.

## 4. Let difficult proofs live separately

Export an open obligation to Lean with its definitions, assumptions and program identity. Have CI check a separately supplied proof of that exact statement and audit its axioms. Keep the owner in control of the statement.

**Pass when** one previously open mathematical claim is proved without a special compiler rule. Changing the claim or relevant code must invalidate stale evidence. A missing proof leaves a required claim open.

## 5. Decide whether to keep the design

Rewrite [SpacerTicket](../04-bench/exp19-rebuild/independent/workshop/README.md) for approval identity, [Payout](../04-bench/exp2-payout/payout.gamma) for retries and deadlines, [Writer](../04-bench/exp4-payments/writer.gamma) for receipt ownership and batching, and [binary search](../04-bench/exp18-prototype/search.gamma) for ordinary computation and loop proofs. Keep the ferry as a second independent check of effects.

Reproduce the [38 release requirements](../04-bench/exp19-rebuild/README.md#release-checks) with their assumptions and rechecks. Retain [15/15 detected faults and 0/6 false accusations](../04-bench/exp19-rebuild/results.md#scorecard). Report unresolved cases separately. Keep independent application and adapter mutations. Measure implementation, specification and proof size separately. Record whether human reviewers identify a wrong ticket, a stale approval and a weakened promise, and how long it takes. Report missing human data explicitly.

**Stop and publish that comparison.** Judge each addition by which mistakes it prevents and what the reviewer has to understand.

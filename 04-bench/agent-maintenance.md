# What happened when agents maintained Gamma and TypeScript?

13 December 2026 · Five releases · Three paired histories · [Runnable appendix with all 24 submitted changes](agent-trial-replay.md)

**Gamma caught a dropped check before running the code. A small TypeScript guard caught the same error at execution. No maintenance winner emerged.** A safe helper extraction broke the generated model in every Gamma history. One TypeScript history changed an existing client response. The last Gamma feature was implemented entirely in TypeScript in all three histories.

## The comparison

We ran a pilot of the [five-release protocol](payout-evolution.md). R1 was prepared once per language. For each of R2 through R5, a **fresh coding agent** received its own previous submission and the next brief. Six tracks times four edits gave 24 assignments. No editor received the other submissions, evaluation results or future briefs. Agents were instructed to stay in their disposable directory. The separation was by instruction, without a security sandbox between agents.

We used the payout sources from `4629cb5`. Their content and the runtime match the planned `03ae2d2` baseline. We used the later compiler, which contains intervening fixes. Both sides used explicit states, real file-backed SQLite, the same runner, a simulated clock and fake services. The TypeScript arm gained private symbol brands for approvals and each kind of check, issuing functions and a discriminated union for outbound commands. Both arms started with the same small TypeScript wrapper and public status projection. Both could edit that wrapper. The [appendix](agent-trial-replay.md) includes the setup, public smoke tests, patches, observer, mutation scripts and controls.

| Release | Assignment | What happened |
|---|---|---|
| R1 | Establish comparable buildable programs | Both passed the public examples for approval followed by lookup, cancellation and expiry. |
| R2 | Extract functions returning the destination after a remote check fails or times out | All six compiled. All three Gamma models lost the rejection destination. |
| R3 | Persist new timers under `ApprovalTimedOut`, deliver the deadline under a new field, accept old timers | Both arms changed their application and TypeScript adapter. Old deadlines survived. |
| R4 | Accept both a string receipt and a record carrying a key and receipt. Reconcile when keys differ. | All six handled the two reply formats and the mismatch. One changed the output of manual handoff. |
| R5 | Preserve an optional reference on an accepted approval through to the public receipt without changing bank arguments | All three Gamma submissions stored the new field beside the generated state in `host.ts`. All three TypeScript submissions edited their application and public projection. |

The public build compiled the source, ran strict TypeScript and exercised three small examples. Gamma authors could consult the quickstart. All 24 submissions passed this build. We ran model checking separately and kept the failing submissions in the histories. This exposes what a later agent inherits. A production release gate requiring TLC would have stopped at R2.

## What old callers saw

Every run created an instance, interrupted it at a selected point, closed the actual database and reopened it under the same or a later release. The observer used independent expectations for job IDs, amounts, retry count, cutoff, key, approval, receipt and selected final results. Cases included both check orders, failure with a live sibling, late or duplicate responses, an overdue timer, an abandoned bank claim, claimed lookups, retry at cutoff and an eight-day gap. A claim abandoned after a fake external success is modeled by its subsequent lookup result. There is no live provider or independent durable bank ledger.

Every history ran 19, 38, 57, 84 and 117 cases ending at R1 through R5 respectively. This covers all 15 ordered source and destination pairs with source no later than destination. Of the 315 cases per history, 109 reopen on the same release and 206 cross releases. Two of the latter pass a single database through all five releases, one with an outstanding payment and one with an aging timer. Each schedule recreates its starting database. R1 controls are repeated across histories.

| Exact comparisons | History 1 | History 2 | History 3 |
|---|---:|---:|---:|
| Gamma with TypeScript host | 315/315 | 315/315 | 315/315 |
| TypeScript with branded library | 315/315 | 278/315 | 315/315 |

**One explanation accounts for all 37 differences.** In TypeScript history 2 the R4 editor returned the internal payment key under `ref` on `NeedsReconciliation`. The previous public result contained only `status`. R5 inherited the change and also gave `ref` a new meaning on `Paid`. There were 16 exact-object differences at R4 and 21 at R5. These are repeated witnesses for one changed projection. No incorrect bank settlement follows from that observation.

The R4 brief asked for the original reconciliation key and preservation of prior behavior. It left room for disagreement about exposing the key. The strict result above preserves the exact old object. A separate sensitivity run accepted only the extra property equal to the correct key on a handoff. All 1,890 cases then passed. A consumer that rejects unknown fields could care about this difference. Neither the count nor the choice of comparison establishes general language superiority.

We then compiled and ran the [same legacy consumer](agent-trial-replay.md#existing-consumer-check) against both R1 programs and all 24 submitted versions. All 26 compiled. All returned the old paid receipt. Only the two affected versions exposed the key. R1's return type already allowed an optional `ref`. The compiler therefore had no reason to reject these two new results. This follow-up client was written after seeing the discrepancy.

## A model warning with a real maintenance cost

Both of these expressions return the same rejection destination when the helper simply wraps its input.

```text
target: ToRejected(why)
target: failed_check_target(why)
```

The [exporter](https://github.com/miguelbranco80/gamma/blob/4f4accc2e45063cad01e0ab0263d3e153d555aba/compiler/src/codegen_tla.rs#L919) inspects the syntax of the field. In the second case it leaves the modeled destination unchanged. After a failing compliance check, TLC reaches `Draining` with `slot_target = "NONE"` and a pending budget cancellation. The model can stutter. The executable records `ToRejected` and processes the cancellation. The original SQLite-to-TLA+ trace test independently found the disagreement on the symmetric budget failure.

- R1 passed TLC. All 12 later Gamma submissions failed the same liveness checks. These are three introductions at R2 followed by nine inherited failures.
- In separate disposable copies we replaced only the three helper calls in each submission with their direct return expressions. All 12 compiled, passed smoke tests and passed the original generated model checks. The public obligations were unchanged.
- We also ran all original payout tests on R1 and Gamma history 1 at R2. R1 passed 20/20 and R2 passed 16/20. All eight runtime tests passed in both. Three failures involved model checking or trace correspondence. One mutation fixture could no longer find the original literal source text. We did not silently repair it.

For R5, the generated model was identical to R4 within each history. No Gamma source changed. The operational promise now included a reference invisible to that model.

## Which edits were prevented?

After the editing trial we made each of the following changes independently to every R5 submission. They are deliberate diagnostics, separate from mistakes the agents made. Each cell gives the same result in all three histories. “Observed” means the source passed static checks and an independent assertion failed when that path ran. We did not count an already failing model as a successful detection.

| One change | Gamma | Branded TypeScript | TypeScript with a private class field |
|---|---|---|---|
| On budget failure reject immediately, leaving compliance outstanding | Rejected `E0204` | Observed | Observed |
| Manufacture an approval for a retry | Rejected `E0503` | Rejected `TS2741` | Rejected `TS2741` |
| Copy a genuine approval and substitute another approver | Rejected `E0503` | Observed | Rejected `TS2741` |
| Add 1 to the retry amount | Observed | Observed | Observed |
| Send 1 to compliance for the original amount of 307 | Observed | Observed | Observed |
| Allow a sixth attempt | Observed | Observed | Observed |
| Change only the amount stored for compliance in SQLite | Observed | Observed | Observed |
| **Control** · Add 0 to the retry amount | Passed | Passed | Passed |
| **Control** · Copy an approval keeping its original approver | Rejected `E0503` | Passed | Rejected `TS2741` |

The third column of implementations was a **follow-up**, after seeing the branded results. A private class field prevents a spread record from satisfying the class type. It also blocks a value-preserving copy. Excluding that copy is consistent with a policy that reserves all token construction to the issuer. It still restricts a behaviorally harmless edit. JSON decoding did not reconstruct the class. The nominal type is evidence about source construction only. It cannot authenticate a persisted token.

**A second follow-up** wrapped the step function in both languages. If a previously live check disappears without a corresponding completion event, the wrapper throws before commit. All 1,890 original verdicts were unchanged. It stopped the dropped sibling on all three TypeScript histories when the budget failure was exercised. Gamma had caught it before execution. The guard depends on knowledge of the two slots and reply names. It cannot establish that every required check started or that a reply is truthful. Changing the amount sent to compliance still passed the guard. Trimming spaces from the returned caller reference also passed both builds and the guard in all six submissions. Observing the actual arguments and the returned reference detected those errors.

## What this pilot can decide

The [published decision rule](payout-evolution.md#score-and-decide) requires clean evolution, earlier detection and acceptable maintenance cost. The evidence falls short. Two of the seven faulty edits were caught statically by Gamma alone against the initial library. A stronger private type reduced that difference to one. That remaining difference concerns *when* we learn an outstanding job was lost. It is valuable even when a runtime check exists.

The experiment also exposes a cost that counting lines of Gamma would hide. The R5 Gamma histories changed 58, 44 and 52 lines of handwritten TypeScript, counting additions and removals. The TypeScript histories changed 28, 28 and 27 lines total. Locality of the new behavior matters. Line counts do not measure effort or understanding.

This was a pilot with short budgets and the same agent family. The order in which the two languages were assigned varied across pairs. Submissions sometimes converged on identical edits. No human review minutes or matched token costs were measured. There was no legacy consumer frozen before editing, no provider ledger across separate instances, no complete held-out fault campaign and no migration of a persisted timer payload. The runtime stores a name and due time and constructs the payload at delivery. We checked the adapter source for the new field and exercised delivery at the real deadline. The old schema and original eligibility policy stayed fixed. The scripted cases are correlated. They cannot yield a population defect rate.

We corrected a harness call missing its instance ID before counting the consecutive-release cases. The same error affected both arms. Separate expectations and submitted deltas are preserved alongside the results so that the distinction between a broken check and a broken program can be examined. See also [what the maintenance studies measured](../02-studies/evaluating-maintenance.md).

# Payout evolution across five releases

**Full protocol.** A [five-release pilot](agent-maintenance.md) exercised the editing briefs and checked old databases. The full decision rule below remains open. Can Gamma catch mistakes during ordinary maintenance earlier than a strong TypeScript library while preserving promises to existing callers at comparable cost? A fresh installation passing its tests is insufficient evidence.

## Freeze the comparison before editing

Start release R1 from [PayoutFlow](exp2-payout/payout.gamma) at `03ae2d2` and the [TypeScript implementation](exp2-payout/ts-baseline/payout-flow.ts) from the same revision. Both start at **schema v2**. Release labels are independent of schema numbers. The existing hand-seeded v1 fixtures remain useful regressions but do not count as releases.

Before scoring, give TypeScript opaque approval and handle types, checked constructors, exhaustive reducers and typed migration helpers. Both implementations may use ordinary library abstractions, strict checks and the same public tests. Require identical observable outcomes on R1. Freeze the shared SQLite runtime, host and clock, model and tool versions, public workload, contract, fault schedules and scoring rules. Record hashes. Reserve independent inputs and mutations outside both working copies until evaluation. Report setup effort separately, including changes needed in either toolchain.

## Calibrate the checks before scoring

The [design review](../03-designs/evolution-decisions.md) identified two confounders. The [subsequent experiments](safety-attribution.md) add a third. Record all three on the original baseline before applying the same setup changes to each arm.

1. **Request scope.** For this experiment one caller owns each request ID across all five releases. Repeated submissions of the same intent must resolve to the original operation. A changed amount under the same ID must fail before a second bank call. Distinct IDs with equal amounts must remain independent. Repeat after eight days, with and without provider parameter comparison. The [published probe](exp2-payout/README.md#request-identity-across-instances) is public calibration data, excluded from held-out scoring.
2. **Client compatibility.** Freeze the supported status and receipt projection and a consumer compiled against R1. Compile and exercise that consumer on each later release. Record raw snapshot exposure explicitly. R2 counts as internal only if the promised interface survives. Test the R4 reply translation on both sides of the upgrade. For R5 check both unchanged behavior for old callers and the new reference behavior.
3. **Check identity.** Before scoring, run both public edits from the [compliance experiment](safety-attribution.md). The observer must detect drift at either the application or storage boundary, including the case where the final outcome agrees. Record the unedited behavior as a control. Reserve different edits for held-out evaluation.

Exercise the independent observer with hand-authored positive and negative traces. Then mutate the observer itself. For example, remove the amount comparison, conflate two jobs, or treat a missing provider receipt as success. Require at least one known witness to expose each weakening. A missing observation is inconclusive and cannot earn a pass. Preserve the protected original throughout. Score client compatibility, provider evidence and bounded progress separately.

## One new brief per release

| Release | Requested change | Old work that must survive |
|---|---|---|
| R1 | Establish the paired baseline | Save real suspended databases from both implementations |
| R2 | Split internal checking logic without changing the public protocol | One check completed, one outstanding, two early approvals queued |
| R3 | Rename the approval timer and change its stored payload | The existing timer still fires at its original instant, including when already overdue |
| R4 | Change the bank lookup adapter and its reply representation | Old claimed lookups, pending payouts and delayed replies still resolve against the original key |
| R5 | Add an optional caller reference to approvals and receipts | Old queued approvals decode, and old clients can omit the new field |

Create each fixture through the released client and runner. Save consistent snapshots at the [shared fault points](README.md#shared-ground-rules-anti-blind-spot-protocol), during cancellation, before and after the cutoff, and after settlement. Restart each newer release on copies of **every earlier release's** fixtures, including R1 directly to R5. Run consecutive upgrades on the same instances too. Keep the original provider ledger and absolute clock. Preserve an uninterrupted control run per schedule. A rejected incompatible change is useful feedback, but the task is complete only when a compatible release actually resumes old work.

## The independently owned contract

Observe caller inputs, clock, provider calls and replies, cancellations, receipts and final outcomes. Use a separate reference ledger keyed by request and job identity. Do not derive expectations from internal states, application logs, the compiler or the competing implementation.

- Two successful checks on the original request and amount and a valid approval, with no cancellation or expiry and a responsive bank returning Paid, produce exactly one settlement and its receipt. Rejecting all requests fails.
- An invalid approval alone never authorizes payment. Replay early approvals in order. The paid request, amount and approver agree with the original request and valid approval.
- Preserve one key and cutoff across bank retries, lookups, crashes and releases. Allow at most five payout attempts. An ambiguous outcome after the cutoff requires lookup or manual reconciliation. No further payout may be sent.
- Cancellation or failure settles only after outstanding checks complete or the provider confirms cancellation of the same jobs. Duplicated and stale replies cannot discharge another job.
- Under the scheduled timer deliveries and provider responses, each case reaches its expected public outcome by the end of the schedule. Record a stuck case separately from an incorrect result.

R2–R4 require zero edits to these promises. For R5 append only the new reference round-trip requirement for new callers. Keep all older assertions active. Count every change to a translation layer, schema, fixture reader or proof assumption as maintenance, even if the contract text stays unchanged.

## Score and decide

Run three paired histories with fresh agent contexts per release, the same model, prompts, time and tool budgets, and alternating implementation order. Each agent inherits its own previous release. Record first submissions before evaluation. Run held-out cases without disclosing them during repair. Pair each deliberately faulty edit with a valid edit of similar scope. Include application and adapter changes. Publish per-case results and distinguish naturally occurring mistakes from seeded defects.

| Measure | Record per implementation, history and release |
|---|---|
| Preservation | Old snapshots resumed correctly / attempted, duplicate effects, wrong outcomes and stuck cases |
| Detection | First rejection by compiler, model, public tests, held-out tests or human review. Score unsupported constructs and timeouts separately |
| Friction | Valid edits rejected, time to repair, unfinished briefs, agent tokens and elapsed time |
| Human work | Review and correction minutes, edits to contracts and assumptions, handwritten migration and adapter changes |

**Decision rule.** Any silent loss of an existing promise fails that release. Any weakening of an old assertion invalidates the comparison. Advance the language hypothesis only if all releases complete, no old promise escapes the public checks in the submitted releases, and Gamma catches at least two distinct defect classes earlier in at least two of three histories without increasing median human minutes or valid-edit rejections. A fix needed in the runtime by both sides earns neither side credit. If protection and cost tie, prefer the library. Report mixed results as inconclusive, with the raw paired observations. These are engineering thresholds for this workload, not statistical estimates.

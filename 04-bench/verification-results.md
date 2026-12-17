# Which mistakes does Gamma catch now?

15 December 2026 · [Compiler comparison](https://github.com/miguelbranco80/gamma/compare/a71e7f7...c810d07) · [Research notes](../02-studies/verification-coverage.md) · [Run CI locally](../scripts/README.md)

In the [original experiment](safety-attribution.md), **the mock compliance service checked 1 and the mock bank received 100**. Both requests were well typed. The workflow visited the right states in the right order. The TLA+ control model was byte-for-byte identical to the model for the correct program.

We then added an executable rule to [payout](exp2-payout/payout.gamma) saying what the compliance service had to receive.

```gamma
enforce compliance_order on Checks.run_compliance(owner, units) =>
  owner == req && units == amount
```

The runtime checks the actual request against the order. CI can now also check the construction at every send before executing the program. For this example the source checker compares `units` with the original `amount`. Changing the send to use `1` fails with `E0825`.

## Try that edit

From the root, after [installing the tools](../scripts/README.md#tools), run

```sh
npm run build:compiler
app=04-bench/exp2-payout
compiler/bin/gamma verify "$app/payout.gamma" --policy "$app/payout.policy" \
  --fixed-window Bank.bank_payout=6d \
  --require Inv_payment_limit --require Reach_fifth_payment_request \
  --require Send_compliance_order --require Send_authorized_payment
```

The command checks two of the six executable rules in this example. [CI requires all six](../scripts/send-evidence.mjs). To try the change in a temporary copy, run

```sh
app=04-bench/exp2-payout
trial=$(mktemp -d)
cp "$app/approval.gamma" "$trial/"
sed 's/send Checks.run_compliance(req, amount/send Checks.run_compliance(req, 1/' \
  "$app/payout.gamma" > "$trial/payout.gamma"
compiler/bin/gamma verify "$trial/payout.gamma" --policy "$app/payout.policy"
compiler/bin/gamma verify "$trial/payout.gamma" --policy "$app/payout.policy" \
  --require Send_compliance_order
```

The first command on the copy still reports `BOUNDED`. The second reports `UNVERIFIED` with the expected and actual argument at the send. In [JSON](../compiler/README.md#checking-each-construction), inspect `runtimeChecks` and `sendAgreements`. An unverified comparison can also mean the checker lacks enough information.

**17 December follow-up.** The [same seven cases](automatic/answers.md) now have independent SQLite runs, single-file explanations, comparisons and separate owner checks. The table below records the earlier experiment.

## What changed automatically?

We ran 28 local checks using the same [TLC release](https://github.com/tlaplus/tlaplus/releases/tag/v1.8.0) for both compilers. Each row below keeps the Gamma input fixed. The first two result columns also use the same policy. For the application rows we took that policy from `a71e7f7`. The last column uses today's policy or additional checks. Every row is a deliberately broken case.

| Behavior | Original compiler | Updated compiler, same rules | What catches it |
|---|---|---|---|
| [Reenter a state before its timer fires](timers.test.mjs) forever | Passed | Counterexample | Replacing the timer ends its previous wait. No single timer stays eligible forever. |
| [Cancel and replace](attempts.test.mjs) every request | Passed | Counterexample | Each replacement starts a new wait for a reply. |
| [Leave Idle](progress.test.mjs) despite `always (in Idle)` | Passed | Counterexample | Check the condition after startup too. |
| [Report publication](reply-flags.test.mjs) when the catalog refused | Passed | Passed | The [publish policy](exp5-publish/publish.policy) ties the visible result to the reply’s `accepted` flag. |
| [Reset attempts to one](counts.test.mjs) on each retry | Passed | Passed | `sent(Bank.bank_payout) <= 5` catches issue six. The full [policy](exp2-payout/payout.policy) finds an incorrect final refusal even earlier. |
| Check the wrong amount | Passed | Passed | `--require Send_compliance_order` blocks it. |
| [Extend the cutoff](windows.test.mjs) from six days to eight | Passed | Passed | `--fixed-window Bank.bank_payout=6d` checks the first deadline and every reuse. |

The updated policies also pass the unmodified programs. Changing the amount or the date still passes the updated payout policy alone. The two options above supply separate checks. A control path can be right while its arguments are wrong.

## Which research ideas helped?

[Translation validation](https://people.eecs.berkeley.edu/~necula/Papers/tv_pldi00.pdf) suggested checking each exported result. Deleting two opportunities for a late payment left all 42 states reachable. [Checking the transitions](outcome-graph.test.mjs) caught the loss. [Comparing the ordinary and policy graphs](../scripts/README.md#does-adding-a-policy-change-the-program) caught swapped handlers that left both JSON reports unchanged. [Weak fairness](https://lamport.azurewebsites.net/tla/safety-liveness.pdf#page=6) helped separate a continuously occupied slot from a single request which actually stays eligible. We [checked the distinction in Lean](counter-proofs/README.md#when-one-bit-is-enough).

[Predicate abstraction](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/tr-2001-10.pdf#page=3) suggested retaining the one Boolean answer that the publisher policy needs. [Trace partitioning](https://www.di.ens.fr/~rival/papers/toplas07.pdf#page=2) helped keep the request ID in `Some(handle)` when another path held `None`. The resulting [source checker](../compiler/src/verify/forward/origin.rs) still drops the equality if two present handles disagree.

## How much confidence does a pass buy?

- **Behavior.** The full payout policy explored 702 states and 1,498 labelled transitions. A [second checker](../compiler/src/verify/coverage.rs) compared 985 eligible inputs, evaluated 8,424 invariant instances and checked four progress rules and 40 witness snapshots. It shares parts of the compiler. The model covers one machine and at most two deferred events. `inputCoverage.openGuards` identifies the [example approval function](exp2-payout/approval.gamma). The model permits either answer. The example uses a test string as a signature.
- **Outgoing values.** CI checks 20 rules at 39 constructions across seven programs. The [survey](../journal/2026-12-15-facts-by-case.md) also found eight reply rules, five queue rules and two requests whose values require more information. Changing a shared fee helper from division by 100 to division by 50 preserved all four source comparisons. The independently written [fee theorem](exp4-payments/proof/Rule.lean.in) and CI’s expected expression caught it.
- **Proofs.** On a separate 82-state graph without the send counter, [Lean](counter-proofs/README.md) checked that every finite path issues at most five payments and that a fifth is possible. This trusts the graph import. Counting requests cannot tell us how many debits occurred.
- **Actual effects.** [Recipient checks](exp8-outcomes/README.md) caught both a second commit and a wrong payment ID in local models and test histories. [Delivery tests](delivery-audit/README.md) compare decisions, saved rows, calls and answers across SQLite reopens. The live provider must supply trustworthy evidence. If the caller and the stored order both say 1, an independent order is necessary to establish that 100 was intended.

In the [delay experiment](delivery-audit/README.md#one-history-two-ledgers) a copy dispatched just before day six produced a second posting with a delay of one day plus one millisecond. With the same key and order, a shared clock and atomic retention of seven days, the [proof](counter-proofs/README.md#how-long-can-a-copy-be-delayed) gives a one-day maximum total delay for a guarantee based on these bounds. A timeout at the client cannot guarantee that. A recipient can instead reject copies at the original cutoff, which can leave the order unpaid.

## Changes to review before upgrading

- [Payout](delivery-audit/README.md#can-an-error-hide-a-completed-payment) treats a bank refusal on a retry as `NeedsReconciliation`. The first refusal can still be final. This assumes the refusal covers that attempt and all its copies. The [scheduler](exp1-scheduler/scheduler.gamma) starts draining on a manual retry at or beyond its cutoff. The TypeScript baselines follow both decisions.
- The [optional context comparison](../runtime/README.md#compare-the-order-before-claiming-work) runs before SQLite commits. Its first successful use in a transaction makes it required for all cooperating workers sharing that database. Review the rollout before enabling it.
- Rebuild generated TypeScript and TLA+. [New diagnostics](../QUICKSTART.md) reject naming collisions, reserved `now` bindings, mismatched automatic replies and invalid constant timeouts. Handwritten protocol layouts must pair a deadline with `Expired`. Replay code uses `@clock_past_safe` for the synthetic clock event. CI pins TLC 1.8.0 and Lean 4.22.0.

For a new application, start with the failure a user would observe. Write the rule and one successful path that reaches the relevant decision. Deliberately break the implementation, then a saved request or adapter. Keep the checks that distinguish those failures from the correct execution.

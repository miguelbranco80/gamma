# Did the recipient do the right thing?

I tried to catch two concrete errors with the existing compiler, generated clients and SQLite runtime. A changed Pi handler repeated a write after losing the reply. A changed payment used `"other"` as its ID. The two errors leave different evidence.

## Run the checks

Use Rust and Cargo, npm, Node 24.3 or later in the 24 series and Java 21. From the repository root, install the [pinned TLC jar](../../scripts/README.md#tools) or set `TLC_JAR` to its absolute path and skip that step.

```sh
npm run build:compiler
npm run tools:tlc
node 04-bench/exp8-outcomes/decisions.mjs
```

[The driver](decisions.mjs) accepts an unused output directory to retain all sources, generated clients, models, traces and `results.json`. It otherwise uses temporary storage. [The variants](programs.mjs) copy the existing [Payout](../exp2-payout/intro/payout.gamma) and [Pi parent](../exp7-pi/proposal.gamma). The original examples remain unchanged. No live bank or Pi installation is involved.

## What can fail before a write?

All ten source variants passed `gamma check`. I ran twelve model checks and exercised the Payout clients with a recording adapter.

| Edit | Check that caught it | When |
|---|---|---|
| Repeat `Tools.finish` on an uncertain result | [Pi’s existing policy](../exp7-pi/proposal.policy) violated `Inv_no_replay` | TLC in CI |
| Pay again after losing the reply | [Payout’s existing policy](../exp2-payout/intro/payout.policy) violated `Inv_no_blind_retry` | TLC in CI |
| Pay a second time after a successful reply | [A stronger policy](one-payment.policy) violated `Inv_no_second_payment` | TLC in CI |
| Pay `"other"` or add a cent | [`original_payment`](payment.gamma.in) | The creation transaction rolls back. Zero adapter calls. |
| Look up `"other"` after a timeout | [`original_lookup`](payment.gamma.in) | The timeout transition rolls back. The original payment has already been attempted. |

The request check is ordinary Gamma. I appended this [contract](payment.gamma.in) to the Payout copies that use it.

```gamma
contract {
  enforce original_payment on Bank.pay(sent, amount) =>
    sent == id && amount == cents
  enforce original_lookup on Bank.lookup(sent) =>
    sent == id
}
```

`id` and `cents` are the immutable arguments supplied when the machine was created. `sent` and `amount` are the actual outbound arguments. The program and the bank ID need not use the same key. The experiment runs instance `job` for payment `case-1`.

In the original model the correct and wrong payment IDs both passed with 16 states. The unguarded client sent `other` and reached `Paid`. Adding the contract left the same TLC verdict. The generated client now raised `ContractError` before sending. `gamma verify` lists the predicates under `runtimeOnly`. An external `.policy` cannot install them.

The other experiment sent the correct ID and amount **twice**. Both requests passed the value guard. The original policy passed with 18 states because it only forbids a request after an uncertain reply or timeout. For this particular one-payment program the stronger rule forbids a new pending payment after *any* handled payment reply. That includes `Posted`. Two reachable witnesses also require paths through success and recovery.

This policy is intentionally conservative. A recipient that safely deduplicates requests might permit multiple attempts. Neither policy counts actual recipient commits or covers two independent instances. A separate observation is needed for those questions.

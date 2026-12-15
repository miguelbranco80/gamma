# One payout, two recovery decisions

A worker asks a bank to debit 4,200 cents. The bank commits, the worker exits before recording a receipt, and another process takes over. What would convince you that the payout happened exactly once in this run?

<picture>
  <source media="(max-width: 600px)" srcset="states-small.svg">
  <img src="states.svg" alt="Paying goes to Paid on Posted. A crash or timeout leads to Checking. The receipt determines whether the next state is Paid or NeedsReview.">
</picture>

## Run the crash

From the repository root on macOS or Linux with Node 24.3+, npm and Rust with Cargo, run

```sh
npm run --silent demo
```

No npm install or real banking service is involved. The [driver](demo.mjs) compiles [payout.gamma](payout.gamma) and a modified copy into separate temporary directories. For each, the [worker](worker.mjs) uses two SQLite files.

1. `worker.sqlite` holds the machine and its outstanding request. `send Bank.pay` and `enter Paying` commit together before contacting the bank.
2. `bank.sqlite` holds the independent debit records. The first process exits inside `Bank.pay` after the insert commits. The driver checks the debit **before** starting the replacement worker.
3. The new worker opens `worker.sqlite`. It finds `Paying` with a claimed write whose previous owner has gone away. One call to `client.runner.pump(id)` delivers `Bank.pay::UncertainCrash` and drives the next request.

The original machine calls `Bank.lookup` and gets `receipt-1`. The changed version calls `Bank.pay` again and gets `receipt-2`. This bank deliberately records every call. The driver checks both transition histories, the returned receipts, the IDs and amounts in the ledger, then removes the temporary copies.

## Verify the debit

After the demo, use Java 21 and Node 24.3+ from the checkout root.

```sh
npm run tools:tlc
app=04-bench/exp2-payout/intro
compiler/bin/gamma verify "$app/payout.gamma" --policy "$app/payout.policy" \
  --require Outcome_Payment --require Inv_no_blind_retry --require Reach_recovered
compiler/bin/gamma audit "$app/payout.outcomes.json" "$app/history.json"
```

The [outcome rule](payout.outcomes.json) checks which order the client sent, which debit committed and which receipt the caller saw. The [control policy](payout.policy) also prohibits a blind retry. Change just the payment ID to `"other"` to see the difference. The same sequence of states now fails `AuthorizedWrite`. [Limits and evidence](../../../compiler/README.md#checking-a-business-outcome).

## Recheck after a negative lookup

In [review.gamma](review.gamma) the bank can still post a debit after it reports `Missing`. The client waits for `Recheck` in `NeedsReview`. Its only response is another read. From the checkout root with the same prerequisites, run

```sh
app=04-bench/exp2-payout/intro
compiler/bin/gamma verify "$app/review.gamma" --policy "$app/payout.policy" \
  --outcomes "$app/payout.outcomes.json" --require Outcome_Payment \
  --require Inv_no_blind_retry --require Reach_recovered --require Resume_Recheck
node --test --test-name-pattern="quiet period|no silent omission|Resume" 04-bench/outcomes.test.mjs
```

Both clients use the same authorization. The verifier tries a late commit on either side of an operator action, including repeated lookups. Change the ID just in the new handler to `"wrong"`. The outcome check fails in `AuthorizedLookup`. The policy still allows the same sequence of states.

`Resume_Recheck` requires a new lookup after every recheck in the sampled graph. It also runs the [three-lookup recovery](../../../compiler/README.md#checking-a-business-outcome) on SQLite. Replace the handler body with `stay NeedsReview`. The other checks still pass but `Resume_Recheck` fails. Nothing forces the operator to act.

## Stop a bad request before it reaches the bank

`npm run --silent demo -- --verify` also audits both bank histories and repeats the two bad requests with [a guarded adapter](guarded.mjs). Its independent instruction maps ticket `job-8` to order `order-7` and payment `invoice-93`. The first mutation supplies the wrong payment ID. No bank call occurs. The second reopens after a successful debit and attempts another payment. The statement already contains a row for the order, so the second call is blocked. The job still requires recovery.

From the checkout root after building the compiler, run `node --test --test-name-pattern="guarded process" 04-bench/outcomes.test.mjs`. The test also changes the actual bank ledger between process launches. A second debit or an extra cent prevents `Paid` through the lookup. An atomic key at the bank is still needed to exclude concurrent writers and late deliveries. [How the guard works](../../../runtime/README.md#guarding-both-routes-to-success).

## Read the machine

The first command above built the compiler. From the checkout root, inspect which handlers can run in `Paying`.

```sh
export PATH="$PWD/compiler/bin:$PATH"
cd 04-bench/exp2-payout/intro
gamma explain payout.gamma Paying
```

`Posted` carries a string receipt. `TimedOut` and `UncertainCrash` both lead to a read. A lookup can report `Missing` even if a delayed write is still on the way. The program leaves that decision to a human in `NeedsReview`. This small example has no automatic retry or manual review service.

The [worker](worker.mjs) opens a generated client. In a Node application the essential calls are

```js
const client = createPayout({ db: "worker.sqlite", externals: { Bank } });
try {
  client.create("order-7", { id: "order-7", cents: 4200 });
  await client.runner.pump("order-7");
  console.log(client.get("order-7").state);
} finally {
  await client.close();
}
```

Create the instance once. After a restart, reuse the database and the instance ID and skip `create`. See the [client guide](../../../runtime/README.md#using-a-generated-client) for automatic background work and the [TypeScript example](../../exp4-payments/README.md#call-from-typescript) for a service with caller-scoped tickets.

## Change the crash handler

In a copy of [payout.gamma](payout.gamma), replace the grouped `TimedOut | UncertainCrash` handler with these two handlers.

```gamma
on Bank.pay::UncertainCrash => {
  send Bank.pay(id, cents, timeout: 5s)
  enter Paying
}
on Bank.pay::TimedOut => {
  send Bank.lookup(id, timeout: 5s)
  enter Checking
}
```

Both requests have the right argument types. Every reply has a handler. This edit still breaks [the policy](payout.policy). The demo applies the change to a temporary copy so you can reproduce the failure without editing the checkout.

## Inspect the counterexample

From the repository root with Java 21 and curl, run

```sh
npm run tools:tlc
npm run --silent demo -- --verify
```

Already have TLC? [Point Gamma at your jar](../../../scripts/README.md#tools) and skip installation. The comparison succeeds only when the original passes and the changed machine produces the expected counterexample. To check **just one program** and keep its generated TLA+, run from the repository root with an unused output directory.

```sh
mkdir -p gamma-reports
compiler/bin/gamma verify 04-bench/exp2-payout/intro/payout.gamma \
  --policy 04-bench/exp2-payout/intro/payout.policy \
  --require Inv_no_blind_retry --require Reach_recovered --require Outcome_Payment \
  --out gamma-reports/payout
```

Open `gamma-reports/payout/report.json` for the verdict and `gamma-reports/payout/Payout.tla` for the generated model. The recovery witness visits `Paying → Checking → Paid`. In the changed machine, TLC reaches `Paying → Paying` on `UncertainCrash` with another payment pending. A single-program check exits nonzero on a counterexample.

## From a handler to TLA+

Find `Step_Paying_Bank_pay__UncertainCrash` in `Payout.tla`. This is the complete action the compiler generated for the crash handler.

```tla
Step_Paying_Bank_pay__UncertainCrash ==
  /\ state = "Paying"
  /\ ~replay_pending
  /\ outbox = "Bank.pay"
  /\ state' = "Checking"
  /\ UNCHANGED linear_live
  /\ outbox' = "Bank.lookup"
  /\ UNCHANGED deferred
  /\ replay_pending' = (Eligible(deferred, ReplayableIn_Checking) /= {})
  /\ seen' = seen \cup {"Bank.pay::UncertainCrash"}
  /\ UNCHANGED past_safe_until
```

Read the unprimed names as “before” and the primed names as “after”. The worker was in `Paying` with `Bank.pay` outstanding. The two decisions in the Gamma handler become `state' = "Checking"` and `outbox' = "Bank.lookup"`. The model also remembers the crash in `seen'`, so the policy can forbid a later payment. The retry edit leaves `state'` at `"Paying"` and sets `outbox'` to `"Bank.pay"`. That breaks the rule in one step.

The model tracks event order for one instance. It cannot establish the amount stored by an adapter or whether a bank honors an idempotency key. The [larger payout](../README.md) explores a bank that remembers keys for seven days and a worker that comes back after eight.

## Did the bank record the intended payment?

After building the compiler, run this from the repository root. It compares an [order, a statement and a caller result](history.json) with the [payment rule](payout.outcomes.json). Change only the bank row's ID or duplicate the row in a copy of the history. Both changes should exit 1.

```sh
app=04-bench/exp2-payout/intro
compiler/bin/gamma audit "$app/payout.outcomes.json" "$app/history.json"
```

See [the CLI guide](../../../compiler/README.md#checking-an-archived-history) for the four possible verdicts.

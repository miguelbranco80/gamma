# Gamma

**If a coding agent rewrites half my program overnight, which of the things I knew about it yesterday are still true?**

The agents seem perfectly happy with TypeScript. It's those of us reviewing their work who could use a little language support.

Gamma is an experimental programming language built around **executable state machines, linear types and temporal logic**. It compiles to **TypeScript**. CI uses **Z3** to check individual decisions and loops, **TLA+** to explore schedules of supported machines and **Lean** for [selected proofs](#what-can-we-prove).

[Run the demo](#quickstart) · [Code, spec and tests](#what-did-the-printer-receive) · [Break two programs](#what-can-we-prove) · [Your first 15 minutes](FIRST_15_MINUTES.md) · [Language guide](QUICKSTART.md) · [What we broke](#what-we-broke) · [Docs and examples](#where-to-start)

## “I preserved the recovery logic.”

The bank debited $42. Your worker crashed before saving the receipt. Here's the [Gamma code](04-bench/exp2-payout/intro/payout.gamma) that decides what happens on restart.

```gamma
state Paying {
  on Bank.pay::Posted(receipt) => {
    enter Paid(receipt)
  }
  on Bank.pay::{TimedOut | UncertainCrash} => {
    send Bank.lookup(id, timeout: 5s)
    enter Checking
  }
}
```

On `UncertainCrash`, the replacement worker asks the bank for the receipt. `send` queues that lookup and `enter` changes the state. The [runtime](runtime/README.md) saves both in one SQLite transaction.

<picture>
  <source media="(max-width: 600px)" srcset="04-bench/exp2-payout/intro/states-small.svg">
  <img src="04-bench/exp2-payout/intro/states.svg" alt="Paying goes directly to Paid on a receipt. After a crash or timeout, Checking looks up the receipt and moves to Paid or NeedsReview.">
</picture>

<details>
<summary><strong>Read the complete four-state program</strong></summary>

```gamma
module Payout
version 1

type Cents = Int where self > 0

external Bank {
  send pay(id: String, cents: Cents,
           timeout: Duration)
    -> Posted(String) | TimedOut | UncertainCrash
  send readonly lookup(id: String,
                       timeout: Duration)
    -> Found(String) | Missing | TimedOut
}

states v1 {
  Paying
  Checking
  terminal Paid(String)
  terminal NeedsReview
}

machine Payout(id: String, cents: Cents)
uses Bank {
  init() => {
    send Bank.pay(id, cents, timeout: 5s)
    enter Paying
  }

  state Paying {
    on Bank.pay::Posted(receipt) => {
      enter Paid(receipt)
    }
    on Bank.pay::{TimedOut | UncertainCrash} => {
      send Bank.lookup(id, timeout: 5s)
      enter Checking
    }
  }

  state Checking {
    on Bank.lookup::Found(receipt) => {
      enter Paid(receipt)
    }
    on Bank.lookup::{Missing | TimedOut} => {
      enter NeedsReview
    }
  }
}
```

The [worker](04-bench/exp2-payout/intro/worker.mjs) supplies the bank adapter. On restart, the runtime delivers `UncertainCrash` for the interrupted write. If the lookup can't confirm the payment, this program stops in `NeedsReview`.

</details>

## Quickstart

The [demo](04-bench/exp2-payout/intro/README.md) crashes and restarts two versions of that worker. One looks up the payment. The other sends it again. The simulated bank accepts every request.

From the checkout root on macOS or Linux, use Node 24.3 or later in the 24 series, npm and Rust with Cargo. You can skip `npm install`.

```sh
npm run --silent demo
```

```text
Local bank · debit saved, reply lost
Lookup  Paying → Checking → Paid  1 debit  $42
Retry   Paying → Paying → Paid    2 debits $84
```

**Both programs finish in `Paid`.** The demo counts the debits in the bank's own database. That's where the extra $42 shows up.

## “How do you know?”

This is the part of the code review I'd like to move into the compiler.

Replace `{TimedOut | UncertainCrash}` with `TimedOut` and the compiler reports `E0602` for the missing reply. Handle the crash like this and the broken program type-checks.

```gamma
on Bank.pay::UncertainCrash => {
  send Bank.pay(id, cents, timeout: 5s)
  enter Paying
}
```

Inspect the decisions and sample crash histories with Z3 and Node 24 from the checkout.

```sh
compiler/bin/gamma review 04-bench/exp2-payout/intro/payout.gamma --recover
```

In the original, `UncertainCrash` leads to a lookup. The edit above allows another payment after a lost answer. [Comparing releases](compiler/README.md#reviewing-a-program) can reproduce a changed request. Whether a second payment request is acceptable depends on what the bank does with it.

We keep a [separate policy](04-bench/exp2-payout/intro/payout.policy) fixed while the agent edits the implementation. The `invariant` forbids another payment after an uncertain result. The `witness` asks for a path that recovers the receipt. A program that gives up on every crash would satisfy the first rule beautifully.

```gamma
contract {
  invariant no_blind_retry:
    always (
      (seen(Bank.pay::UncertainCrash)
       || seen(Bank.pay::TimedOut))
      ==> !pending(Bank.pay)
    )

  witness recovered:
    seen(Bank.pay::UncertainCrash)
    && seen(Bank.lookup::Found)
    && is_terminal
}
```

With Java 21 and curl, check both versions. The demo makes the edit in a temporary copy. If you already have TLC, skip the first command. If the release checksum changes, use the [pinned source build](scripts/README.md#tools).

```sh
npm run tools:tlc
npm run --silent demo -- --verify
```

```text
Lookup  BOUNDED · 8 states · witness reached
Retry   COUNTEREXAMPLE · Inv_no_blind_retry
        init → Paying
        Bank.pay::UncertainCrash → Paying
Audit   matched the lookup · caught two debits on retry
Guard   blocked the wrong ID before payment · blocked the retry after 1 debit
```

TLC, the TLA+ model checker, found a path back to `Paying` with a second payment queued. You can [read the generated TLA+](04-bench/exp2-payout/intro/README.md#from-a-handler-to-tla) and [replay the failure](04-bench/exp2-payout/intro/README.md#inspect-the-counterexample). `BOUNDED` means the checks passed within the [model's limits](compiler/README.md#assumptions-and-bounds).

To see the obligations grouped by handler, run `compiler/bin/gamma review 04-bench/depot/packet/baseline.gamma --decisions`. For the [Payout and Writer examples](04-bench/exp19-rebuild/README.md), `gamma ci` checks the declarations and runs the failure scenarios against SQLite.

## What we broke

- **Same model, different behavior.** In the [larger payout experiment](04-bench/safety-attribution.md), the mock bank paid 100 after compliance checked 1. All 20 tests at the time passed. The TLA+ models were byte-for-byte identical. We'd modeled whether the check passed and left out what it checked. [We now check the amount at every compliance request](04-bench/verification-results.md).
- **Same review, different rules.** In the [radio experiment](04-bench/aircheck/README.md#first-reading-at-830de3c), six mistakes and five matching edits printed exactly the same short report. Comparing each program with the previous release caught all eleven mistakes in the trial.
- **Same behavior, different model.** In a [five-release trial with coding agents](04-bench/agent-maintenance.md), all three agents working in Gamma extracted a helper function. The running code still handled a failed check correctly. Our exporter lost the rejection path and TLC reported a possible hang.

Gamma [checks the transitions TLC explored](scripts/README.md) and [tests actual executions against those paths](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-model-follow-the-real-program). Every passing `--policy` run also checks [whether observing more changed the choices available to the program](compiler/README.md#keeping-a-public-policy-outside-the-implementation). CI repeats that comparison [independently on five programs](scripts/README.md#does-adding-a-policy-change-the-program).

## What can we prove?

**Try two one-line mistakes.** With the [quickstart](#quickstart) tools and Z3 on your path, run the [verification prototype](04-bench/automatic/core-demo.mjs). It edits temporary copies and checks both versions against the same requirements.

```sh
npm run --silent demo:core
```

```text
Payout · Can it queue a sixth payment request?
  Original       Proved at most 5. SQLite reached 5.
  Reset to 1     SQLite queued request 6 on RetryNow at decision 19.

Writer · Does the receipt match the waiting caller’s posting?
  Original       Proved the caller’s rule. SQLite published both answers.
  Omit posting   Right ticket, wrong receipt. The caller blocked publication.
```

[Writer](04-bench/exp4-payments/writer.gamma) can select the right ticket and still offer a receipt for another posting. The [calling task](04-bench/exp4-payments/payout-v2.gamma) checks the posting before it accepts the answer. That check caught the edit. The [adapter](04-bench/exp4-payments/providers.ts) still has to verify that the ledger entry exists.

[How the verifier works](03-designs/verification-core/README.md) · [What changed](03-designs/verification-core/adoption.md#decision-authority-21-december-2026) · [What does a passing check mean?](03-designs/verification-evidence.md)

In the [larger payout program](04-bench/exp2-payout/payout.gamma), [linear types](QUICKSTART.md#layer-4--safety--verification) prevent a handler from silently dropping an unfinished budget or compliance check. After approval, this program can retry a payment following a lookup. Here are two lines from its [policy](04-bench/exp2-payout/payout.policy).

```gamma
invariant payment_limit: always (sent(Bank.bank_payout) <= 5)
witness fifth_payment_request: sent(Bank.bank_payout) == 5
```

Run the [new verification core](compiler/README.md#the-verification-core) with Node 24 and Z3 to check both statements. It proves the ceiling over the program's decisions and runs the fifth request through SQLite. Reset the retry counter to `1` and the same command can show you a sixth request.

```sh
app=04-bench/exp2-payout
compiler/bin/gamma verify "$app/payout.gamma" --core --policy "$app/payout.policy" \
  --require Inv_payment_limit --require Reach_fifth_payment_request
```

For a reviewable CI run, add `--out payout-core`. To [reproduce it](compiler/README.md#rechecking-saved-evidence), rerun the same command with `--recheck payout-core` in its place.

**What if you leave out the extra policy file?** Gamma can [rediscover the retry counter](journal/2026-12-19-payout-without-the-extra-policy.md) while checking the progress rule in Payout itself. Resetting that counter breaks the model check.

**Can approval win after its timer is due?** [Run both orders](journal/2026-12-19-the-clock-and-the-pump.md) at 24 hours plus one millisecond. With the same SQLite history and the same approval, one order queues a payment. The other rejects it.

**Can a program pass its progress check and still wait forever?** [Writer](04-bench/exp4-payments/writer.gamma) promises to start watching for a receipt. It can do exactly that and spend the rest of its life watching. [Run both questions](compiler/README.md#temporal-checks-in-the-core) to see the fair cycle generated from the same decisions.

**Are we assuming the bank will answer?** [The two checks](journal/2026-12-22-reply-fairness-across-attempts.md) give different answers on the same Payout program. A timeout can repeat forever. The conditional result needs the bank's promised cancellation replies.

**Can I deploy between two receipts?** [The upgrade check](compiler/README.md#checking-an-earlier-release) opens two copies of a real SQLite checkpoint. One runs the previous code and the other runs your edit. [Changing one saved field](journal/2026-12-19-when-both-callers-still-wait.md) leaves new launches unchanged and shows the wrong receipt to an existing client.

**How many times did the bank debit the account?** Counting requests can't answer that. The [recipient experiments](04-bench/exp8-outcomes/README.md) include one call that wrote twice and two calls that wrote once.

<details>
<summary><strong>Check the payment ID, amount and receipt against the bank's records</strong></summary>

Change `Bank.pay(id, cents, …)` to `Bank.pay("other", cents, …)` in the small demo and the states still look right. The [payment rule](04-bench/exp2-payout/intro/payout.outcomes.json) requires the authorized ID and amount. To verify and audit the original program, run from the checkout root with the tools above.

```sh
app=04-bench/exp2-payout/intro
mkdir -p gamma-reports
compiler/bin/gamma verify "$app/payout.gamma" --require Outcome_Payment --out gamma-reports/payment
compiler/bin/gamma audit "$app/payout.outcomes.json" gamma-reports/payment/outcomes/example-1-recovery.json
```

[Verification](compiler/README.md#checking-a-business-outcome) explores lost replies and delayed writes for the supplied orders. It also runs the compiled client against SQLite, once normally and once across a restart. The audit compares the order, recipient rows and caller's receipt. For a live service, supply the recipient's own records.

</details>

## Every unit accounted for. Still the wrong shipment.

A warehouse holds three units for a customer. The shipping handler puts all three back on the shelf. The stock invariant passes. The same three units are available for another order.

The [warehouse program](04-bench/exp18-prototype/warehouse.gamma) also says what a shipment must **change**. This is one of its checks.

```gamma
let ship = input.order == old.order && old.status == "Held"
ensures ship_units:
  after.fulfilled == before.fulfilled + (if ship { old.units } else { 0 })
    && after.available == before.available
```

```sh
compiler/bin/gamma verify 04-bench/exp18-prototype/warehouse.gamma --core --require check/ship_units
```

[Run the bad edit](04-bench/exp18-prototype/README.md#warehouse) or try a [binary search](04-bench/exp18-prototype/search.gamma). Change `lo = mid + 1` to `lo = mid` and the verifier can no longer establish that the loop finishes.

## What did the printer receive?

A workshop approves ten spacers. A one-line edit tells the printer to make one and adjusts the leftover material. The arithmetic balances. The inspector signed off on ten.

All 17 required verification checks passed on the edit. This line in the [executable test](04-bench/exp19-rebuild/independent/workshop/app.test.gamma) caught it.

```gamma
expect pending Printer.ticket {serial:"B-17", pieces:10, offcutMm:50}
```

Read the [program](04-bench/exp19-rebuild/independent/workshop/app.gamma) beside the [owner's rules](04-bench/exp19-rebuild/independent/workshop/app.spec.gamma). The send rule can check that the printed quantity fits. It cannot refer to the saved draft the inspector approved. That is a [language limitation](ISSUES.md#verification--backends).

With [Z3, Java and TLC](scripts/README.md#tools) installed, run the original from the checkout root.

```sh
compiler/bin/gamma ci 04-bench/exp19-rebuild/independent/workshop/app.gamma --require peak/Printer.ticket/1
```

One command checks the obligations and runs the examples against SQLite. [Replay the faulty edits](04-bench/exp19-rebuild/independent/README.md#replay-all-three) to see which component catches each one.

**[Next language work](03-designs/contracts-and-identity.md)** starts with the missing comparison between the approved draft and the outgoing ticket. The plan covers effect checks, inline contracts, restricted dependent types and separate proofs.

## Try it in a new directory

From the checkout root, choose an unused destination. Start with a [machine](compiler/starter/machine/README.md) for incoming events or a [task](compiler/starter/README.md) for a sequence of calls. Both compile to state machines.

```sh
npm run build:compiler
export PATH="$PWD/compiler/bin:$PATH"
gamma new --machine ../pickup
cd ../pickup
npm start
npm test
```

Open [main.gamma](compiler/starter/machine/main.gamma) and try collecting a parcel before it arrives. Keep the checkout nearby. The generated code imports its runtime from there.

To write a `task`, follow [Your first 15 minutes](FIRST_15_MINUTES.md) from the checkout. You’ll lose a reply, restart the service and break a rule with a one-line edit.

## Where to start

| I want to… | Start here |
|---|---|
| Write Gamma | [Language guide](QUICKSTART.md) · [State machines](QUICKSTART.md#layer-3--the-state-machine) · [Tasks and await](QUICKSTART.md#sequential-work-with-task-and-await) · [CLI](compiler/README.md) |
| Read an application | [Six small apps](04-bench/exp6-first-use/README.md) · [Robot scoring](04-bench/sprint/README.md) · [Interview excerpts](04-bench/gallery/README.md) · [Bird census](04-bench/field-trial/README.md) · [Equipment recalls](04-bench/exp9-field-recalls/README.md) · [Audio cue meter](04-bench/exp10-cue-meter/README.md) · [Radio encore](04-bench/exp11-encore/README.md) · [City bikes](04-bench/exp12-transfer/README.md) · [Radio mix desk](04-bench/exp13-radio/README.md) · [Print workshop](04-bench/exp14-split/README.md) · [Parallel payout checks](04-bench/exp2-payout/payout.gamma) · [Git publisher](04-bench/exp5-publish/README.md) · [Pi Durable](04-bench/exp7-pi/README.md) |
| Use Gamma with other code | [Call from TypeScript](04-bench/exp4-payments/README.md#call-from-typescript) · [Run Gamma as the service](04-bench/exp4-payments/README.md#run-gamma-as-the-main-program) · [Check provider replies](runtime/README.md#checking-a-providers-claim) |
| Verify a change | [CI setup](scripts/README.md) · [Runtime contracts](QUICKSTART.md#enforcing-an-exchange) · [Public results](compiler/README.md#checking-the-public-promise) · [Compare releases](compiler/README.md#comparing-releases) |
| Inspect the evidence | [Rebuild results](04-bench/exp19-rebuild/results.md) · [Run the checks](04-bench/exp19-rebuild/README.md) · [Three independent builds](04-bench/exp19-rebuild/independent/README.md) · [Earlier prototype](04-bench/exp18-prototype/results.md) · [Earlier checks](04-bench/exp18-prototype/README.md) · [Part 2 draft](04-bench/gamma-part-2.md) · [Computational core](04-bench/exp17-computation/README.md) · [Three counterexamples](04-bench/exp17-computation/review.md) · [Frozen verifier trial](04-bench/exp16-transfer/README.md) · [Automatic verification study](04-bench/automatic/README.md) · [Equivalent rewrites](compiler/README.md#checking-equivalent-decisions) · [Which mistakes does Gamma catch?](04-bench/verification-results.md) · [Automatic retry proofs](04-bench/automatic/bounds/README.md) · [Lean arithmetic](04-bench/exp4-payments/README.md#prove-the-payment-calculation) · [Pi string proofs](04-bench/exp7-pi/README.md#when-equal-items-disappear) · [Known gaps](ISSUES.md) |
| Follow the research | [Rebuild goals](03-designs/rebuild-goals.md) · [Prototype criteria](03-designs/prototype-criteria.md) · [Three proposed Gamma programs](03-designs/writing-gamma.md) · [What needs rebuilding?](03-designs/computation.md) · [Why standalone?](03-designs/standalone-gamma.md) · [Design experiments](03-designs/safe-changes.md) · [Verification literature](02-studies/verification-coverage.md) · [Journal](journal/README.md) |

## Layout

[Compiler](compiler/README.md) · [Runtime](runtime/README.md) · [Optional Advisor](advisor/README.md) · [Foundations](01-foundations/README.md) · [Prior work](02-studies/README.md) · [Designs](03-designs/README.md) · [Experiments](04-bench/README.md) · [Contributing](AGENTS.md)

Gamma is a language experiment by [Miguel Branco](https://github.com/miguelbranco80). The name comes from the Euler–Mascheroni constant, γ.

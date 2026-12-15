# Gamma

Gamma is a standalone language for writing software that survives crashes. Write a **state machine** once. Gamma compiles it to **TypeScript** you can run and a **TLA+ model** you can check in CI.

**[Run the demo](#quickstart)** · [First 15 minutes](FIRST_15_MINUTES.md) · [Language docs](QUICKSTART.md) · [Examples](04-bench/exp6-first-use/README.md) · [CLI](compiler/README.md) · [Runtime](runtime/README.md) · [CI and proofs](scripts/README.md)

## The bank paid. Your worker crashed. Now what?

Your worker died before saving the receipt for a $42 payment. On restart, should it send the payment again or look up the original? Both versions finish in `Paid`. **One debits $84.**

<picture>
  <source media="(max-width: 600px)" srcset="04-bench/exp2-payout/intro/states-small.svg">
  <img src="04-bench/exp2-payout/intro/states.svg" alt="Paying goes directly to Paid on a receipt. After a crash or timeout, Checking looks up the receipt and moves to Paid or NeedsReview.">
</picture>

In [payout.gamma](04-bench/exp2-payout/intro/payout.gamma), a crash takes you from `Paying` to `Checking`. If the bank can’t confirm the payment, stop for review.

```gamma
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

`send` queues a request. `enter` sets the next state. Gamma saves both in one SQLite transaction. The bank has its own database. When the worker restarts with an interrupted write, the runtime delivers `UncertainCrash` and the `Paying` handler decides what to do.

<details>
<summary><strong>See the types and the bank interface</strong></summary>

These are the opening lines of the [same file](04-bench/exp2-payout/intro/payout.gamma). The compiler checks that handlers cover every declared reply. A [JavaScript adapter](04-bench/exp2-payout/intro/worker.mjs) performs the actual I/O.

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
```

</details>

## Quickstart

From the checkout root on macOS or Linux, use **Node 24.3+**, npm and **Rust with Cargo**. You can skip `npm install`. The demo runs entirely against a local bank.

```sh
npm run --silent demo
```

The [demo](04-bench/exp2-payout/intro/README.md) changes just the crash handler between runs. Each time, the worker exits after the debit commits. A new process opens the same files.

```text
Local bank · debit saved, reply lost
Lookup  Paying → Checking → Paid  1 debit  $42
Retry   Paying → Paying → Paid    2 debits $84
```

A test that checks only the final state passes both versions. The demo counts debits in the bank’s own SQLite database. This bank deliberately accepts repeated requests.

## Catch the change before it ships

Change `Bank.pay::{TimedOut | UncertainCrash}` to `Bank.pay::TimedOut`. The compiler reports `E0602` for the missing reply. Add this handler and the program type-checks again.

```gamma
on Bank.pay::UncertainCrash => {
  send Bank.pay(id, cents, timeout: 5s)
  enter Paying
}
```

How do you catch a retry that type-checks? Keep the rule in a [separate policy](04-bench/exp2-payout/intro/payout.policy). The `invariant` forbids another payment after an uncertain result. The `witness` asks for at least one path that recovers the receipt after a crash.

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

With Java 21 and curl, check both versions against that policy. If you [already have TLC](scripts/README.md#tools), skip the first command.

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

TLC found a way back to `Paying` with another payment queued. [See the crash handler in TLA+](04-bench/exp2-payout/intro/README.md#from-a-handler-to-tla) or [inspect the trace](04-bench/exp2-payout/intro/README.md#inspect-the-counterexample). TLC checks event order in a [finite model](compiler/README.md#assumptions-and-bounds). The bank’s behavior and the [actual amount](04-bench/exp4-payments/README.md#prove-the-payment-calculation) need their own checks.

## Did the bank debit the right order?

Change `Bank.pay(id, cents, …)` to `Bank.pay("other", cents, …)` and the states still look right. The [payment rule](04-bench/exp2-payout/intro/payout.outcomes.json) requires the authorized ID and amount. With the tools above, run from the checkout root.

```sh
app=04-bench/exp2-payout/intro
mkdir -p gamma-reports
compiler/bin/gamma verify "$app/payout.gamma" --require Outcome_Payment --out gamma-reports/payment
compiler/bin/gamma audit "$app/payout.outcomes.json" gamma-reports/payment/outcomes/example-1-recovery.json
```

[Verification](compiler/README.md#checking-a-business-outcome) explores lost replies and delayed writes for the supplied orders. It also runs the compiled client against SQLite, once normally and once across a restart. The audit compares the order, recipient rows and caller's receipt. For a live service, supply the recipient's own records.

Computed values need a different check. A formatter that drops duplicate items turns `after:yes,yes` into `after:yes`. [Pi's owner](04-bench/exp7-pi/proposal.outcomes.json) specifies the two inputs in order. [CI checks the actual write and receipt lookup](04-bench/exp7-pi/README.md#when-equal-items-disappear), including a Lean proof of the extracted string equations.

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

| What you want to do | Code and documentation |
|---|---|
| Learn the language | [Types and functions](QUICKSTART.md#layer-1--plain-data--pure-logic) · [State machines](QUICKSTART.md#layer-3--the-state-machine) · [Tasks and await](QUICKSTART.md#sequential-work-with-task-and-await) |
| Make failures explicit | [Linear resources](QUICKSTART.md#layer-4--safety--verification) · [Timers and deadlines](QUICKSTART.md#a-timer-and-a-deadline) · [Runtime contracts](QUICKSTART.md#enforcing-an-exchange) |
| Connect an application | [Call from TypeScript](04-bench/exp4-payments/README.md#call-from-typescript) · [Run Gamma as the service](04-bench/exp4-payments/README.md#run-gamma-as-the-main-program) · [Check adapter replies](runtime/README.md#checking-a-providers-claim) |
| Change live code | [Migrate saved state](QUICKSTART.md#7-migrate-live-schema-upgrades) · [Compare releases](compiler/README.md#comparing-releases) · [Check what callers observe](compiler/README.md#checking-the-public-promise) |
| Check a business outcome | [Verify requests and commits](compiler/README.md#checking-a-business-outcome) · [Audit actual payments](compiler/README.md#checking-an-archived-history) · [Duplicate writes and payment identity](04-bench/exp8-outcomes/README.md) |
| Verify a system | [Which mistakes does Gamma catch?](04-bench/verification-results.md) · [TLA+ and TLC](compiler/README.md#checking-a-contract) · [Worker model](04-bench/exp7-pi/driver/model/README.md) · [Two clients and a shared worker](compiler/README.md#checking-a-task-and-a-worker-together) · [Lean arithmetic](04-bench/exp4-payments/README.md#prove-the-payment-calculation) · [Lean path proofs](04-bench/counter-proofs/README.md) · [Full CI setup](scripts/README.md) |
| Read a working application | [Six small apps](04-bench/exp6-first-use/README.md) · [Parallel payout checks](04-bench/exp2-payout/payout.gamma) · [Git publisher](04-bench/exp5-publish/README.md) · [Pi Durable](04-bench/exp7-pi/README.md) · [Recovery](04-bench/exp7-pi/driver/README.md) |

## Guiding question

**When an AI agent rewrites your code, which guarantees can you make it preserve?** Gamma is an experimental language by [Miguel Branco](https://github.com/miguelbranco80). [Why standalone?](03-designs/standalone-gamma.md) · [What we tested](03-designs/safe-changes.md) · [Known gaps](ISSUES.md) · [Research journal](journal/README.md)

## Layout

[Compiler](compiler/README.md) · [Runtime](runtime/README.md) · [Foundations](01-foundations/README.md) · [Prior work](02-studies/README.md) · [Designs](03-designs/README.md) · [Experiments](04-bench/README.md) · [Contributing](AGENTS.md)

The name comes from the Euler–Mascheroni constant, γ.

# Gamma

Gamma is a standalone programming language for writing safe software. It is an experimental project by [Miguel Branco](https://github.com/miguelbranco80).

A parcel desk saved a label. The reply never arrived. The program restarted. **Should it print again?**

In [this program](compiler/starter/main.gamma) a lost reply leads to a lookup. Only a read is retried.

```gamma
let label: String = await Desk.issue(operation, item, timeout: 5s) as Printing {
  ignore Cancel
  Printed(code) => resume code
  TimedOut | UncertainCrash => await Desk.lookup(operation, timeout: 5s) as Recovering {
    ignore Cancel
    Found(code) => resume code
    TimedOut => retry
  }
}
```

Gamma compiles that code to a state machine. The runtime commits the next state and outgoing work together in SQLite. The compiler also generates a finite TLA+ model for checking event order. The desk still has to keep an accurate record of the labels it issued. If a label never appears, this example can keep waiting.

## Try it in a new directory

Use **Node 24 with npm** and **Rust with Cargo** on macOS or Linux. From the repository root, choose a destination that does not exist yet.

```sh
npm run hello -- ../my-desk
export PATH="$PWD/compiler/bin:$PATH"
cd ../my-desk
npm test
```

Look for `Label P42` on the recovery line and two passing tests. The demo saves a real label record in a second SQLite file, simulates a lost reply and reopens both databases. `npm run hello` alone uses a temporary directory. Neither route requires an npm install, Java or Lean.

**[Your first 15 minutes](FIRST_15_MINUTES.md)** walks through a one-line change that compiles, fails a test and produces a counterexample. Keep the checkout while using these projects. Rebuild the bindings after moving either directory.

## Where to start

| If your program needs to… | Start here |
|---|---|
| Wait for replies, recover and return a result | `gamma new desk` · [Task and adapters](compiler/starter/README.md) |
| React to incoming events or timers | `gamma new --machine pickup` · [Generated client](runtime/README.md#using-a-generated-client) |
| Run as a service or inside an existing application | [JSON commands](compiler/README.md#running-a-service) · [TypeScript caller](04-bench/exp4-payments/README.md#call-from-typescript) |
| Check a change in CI | [Verification guide](scripts/README.md) · [Separate owner policies](compiler/README.md#checking-a-contract) |
| Find a small working app | [Booking, repairs, archiving, loans, appointments and print jobs](04-bench/exp6-first-use/README.md) |

Both starters use the same compiler and runtime. [The syntax reference](QUICKSTART.md) covers implemented features. Read about [known gaps](ISSUES.md) and [recovery from an old backup](journal/2026-12-14-not-yet.md) before relying on these guarantees.

## Quickstart

For the **full repository checks**, return to the root. Use Git, Node 24.3 or later in the 24 series, Rust, Java 21, curl and the [Lean prerequisites](scripts/README.md#tools). The starter above is independent of this setup.

```sh
npm ci
npm run tools:tlc
npm run tools:lean
npm run verify
```

Open `summary.md` in the printed report directory. The [verification guide](scripts/README.md) explains which results are bounded, proved or checked only at execution.

## Guiding question

> When AI coding agents make writing code cheap, what language primitives, module boundaries, effect rules, failure models, and verification mechanisms keep a software artifact genuinely maintainable over time — resisting entropy across refactors, feature additions, live upgrades, and sloppy changes?

[Why a standalone language?](03-designs/standalone-gamma.md) · [What transferred from payments to publishing?](04-bench/generalization.md) · [What happened when six agents tried the docs?](04-bench/exp6-first-use/README.md)

## Layout

- [Compiler](compiler/README.md), [runtime](runtime/README.md) and [verification](scripts/README.md)
- [Foundations](01-foundations/README.md), [prior work](02-studies/README.md), [design studies](03-designs/README.md) and [experiments](04-bench/README.md)
- [Research journal](journal/README.md), [open issues](ISSUES.md) and [contributor instructions](AGENTS.md)

The name comes from the Euler–Mascheroni constant, γ.

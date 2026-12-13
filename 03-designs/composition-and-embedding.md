# Next study — composing Gamma inside an existing application

**Planned · 13 December 2026.** Can we put the parts of a payment service that need stronger guarantees in Gamma, keep the rest in TypeScript, and still explain what happens to every caller after a crash or a change?

The [decision core](decision-core.md) ran bounded payout and Writer programs separately. The [current prototype](../runtime/README.md) already embeds individual machines in a TypeScript host. We have yet to test the promises of one application spanning both boundaries.

## Write the application first

Start with the smallest readable end-to-end example and its public contract. Show the Gamma source alongside the TypeScript a developer would add to an existing service. Review both before expanding the compiler.

```text
TypeScript host     HTTP, authentication, existing clients and deployment
    PaymentService  machine accepting concurrent submissions and cancellations
        payout      task per accepted request
            fee     pure function
            Bank    typed external adapter
            Ledger  shared Writer machine handling overlapping batches
                classify    pure function assigning per-caller outcomes
                Storage     typed external adapter
```

**Inside Gamma**, specify how `fn`, `task` and `machine` share types, authority and ownership. A handler can start a task and commit. A task can await a machine reply. Identify the precise transaction boundaries, where a caller's identity survives a wait, how cancellation propagates and who owns unresolved work after restart or upgrade.

**At the host boundary**, try adopting one function, one task and then the service. Sketch generated bindings for ordinary calls, durable tickets that can be reopened and typed machine events. Keep the host's existing libraries. Decide who drives recovery, how an HTTP retry rejoins an accepted request and what happens if the host commits its own database update separately. Identify which adapters can bypass a guarantee and how to observe their actual inputs and outputs. Compare with standalone execution of the same core. Other language bindings can follow if the interface holds up.

## The first case to break

Submit two equal-amount payouts for different callers. The bank posts A but its acknowledgment is lost. A lookup confirms the posting. Both tasks submit their ledger writes and B's receipt arrives first. Restart the host, resubmit A through the old client and upgrade with work outstanding. Also try cancellation before and after payment authorization, partial storage failure, a swapped response and an altered bank command.

Decide what the client may see **when the bank has paid but the ledger is still pending**. A storage failure cannot prove nonpayment. Check that recovery can finish recording A without a second posting or assigning B's receipt to A. Require a healthy run where both callers get their own results.

## How to judge it

1. Define the minimal language and operational rules the example needs. Keep the present compiler and runner as controls. Try a small Rust interpreter over the typed decisions with SQLite before adding a second execution backend.
2. Generate a **composed** TLA+ model. Compare its reachable behavior with execution. Independently observe client results, stored commands and fake bank and ledger records. Check required inputs and progress as well as safety.
3. Use the [verification plan](gamma-verification.md) to test local calculations with SMT or Dafny, study Lean proofs of ownership and translation, and inject faults into the application and host adapters. Record the bounds, trust assumptions and any gaps in CI coverage.
4. Repeat the [maintenance comparison](../04-bench/agent-maintenance.md) against a strong TypeScript implementation. Measure review effort, including host code. If critical promises still rely on callers remembering an unchecked convention, redesign that boundary. If a library gives comparable protection with less work, prefer it.

The first deliverable is the paired source sketch, public contract and failure timeline. This study leaves the decision to rebuild Gamma open.

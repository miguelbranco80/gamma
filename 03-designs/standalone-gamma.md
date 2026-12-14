# Standalone Gamma

**Decision confirmed 14 December 2026.** Gamma is a standalone programming language for writing safe software. Developers write the program once in `.gamma`. The compiler, verification tools and integrations ship together. Embedding means calling compiled Gamma from another application. Host-language builders, macros and embedded dialects are out of scope.

The existing [compiler](../compiler/README.md) already accepts standalone source. The [shared decision tree](../compiler/src/decision.rs) now feeds both code generators for existing machines. The completed milestones below connect the research questions to executable checks. The [original experiment](../04-bench/exp3-embedding/README.md) began with thirteen handwritten Rust rules. [Payments and a Git publisher](../04-bench/generalization.md) now derive their decisions from Gamma source.

## One program, two ways to run it

| Who owns the application? | What the developer does | What Gamma must provide |
|---|---|---|
| An existing application | Import generated bindings, call a pure function or submit a payout and reopen the ticket after a restart. | Typed arguments and results, stable client versions, scoped request identity and an explicit way to start and stop recovery. |
| Gamma | Run a Gamma entry point that serves requests and calls external services through declared interfaces. | A runner that owns startup, recovery, scheduling and shutdown. Supply implementations of external operations through configuration. |

TypeScript is the first integration. Both modes run the same compiled payment logic. The owner of the process determines who drives recovery. A deployment must identify that owner. A caller disconnecting cannot silently discard accepted work.

Keep the public interfaces small. Ordinary functions return values. Long-running calls return durable tickets with status and cancellation. External adapters implement declared operations with typed replies, timeouts and correlation to the original command. Observability hooks receive events for logs, metrics and traces. Giving a hook the ability to change a decision makes it part of the program's trusted inputs.

## First compiler change

We started with one real failure in [PayoutFlow](../04-bench/exp2-payout/payout.gamma). Budget fails while the compliance check is still running. Gamma must cancel that check, wait for it to finish and then reject the payout. [Extracting a helper](../journal/2026-12-13-extracting-a-helper.md) made the original exporter forget the intended rejection even though the executable preserved it.

1. Reproduce that disagreement in a small `.gamma` regression. Keep the inline and helper forms as equivalent programs.
2. Use the existing parser and checker. Translate this path once into typed decisions that retain source locations, the trigger, guards, live obligations, destination and ordered commands. Have execution and TLA+ generation consume those decisions. Start with the smallest complete machine that covers this path.
3. Compare the committed SQLite trace with the generated model and an independent expectation. Both source forms must reach rejection after draining. Change the destination to cancellation and require the independently specified rejection rule to fail. Remove the wait and require the ownership check to reject it.
4. Surface unsupported constructs with the relevant source location and affected claim. A required check with missing coverage must block CI.

The [regression](../journal/2026-12-14-drain-decision.md) and [verification report](../journal/2026-12-14-verification-report.md) implement this milestone. The [CI command](../scripts/verify.mjs) requires each named property and compares the regenerated source and model with the committed files. Scope is the drain decision and the stated model fragment. Receiver identity and retry policy still need independent tests.

A second [payout regression](../04-bench/exp2-payout/README.md#keeping-the-other-check-alive) needed a stronger contract. A live handle must still have a pending request. Changing `stay` to `enter` preserved the handle while cancelling its request. All four reply orders across checking and draining now have SQLite witnesses and model counterexamples. Ambiguous attempt counts block verification.

## Running payout and Writer

We compiled the [payout and shared Writer example](composition-and-embedding.md) from Gamma source. A `task` suspends at `await` while an explicit `machine` handles overlapping writes. Each caller has a durable reply address. Keep the existing [Rust rules and TypeScript control](../04-bench/exp3-embedding/README.md) as independent comparisons.

The [process comparison](../04-bench/exp4-payments/README.md#compare-both-entry-points) runs both orders through the generated TypeScript binding and `gamma run`. It loses one bank acknowledgment, confirms the other entry first, restarts, upgrades and retries the original ticket. The two paths agree on public answers, saved commands and recipient histories. Injecting the other customer's ledger entry under the right bank posting reaches the independent evidence check and rolls back.

The [combined check](../04-bench/exp4-payments/README.md#model-the-participants-together) detects a broken transfer between participants. It samples compiled decisions for this application and provides the composition in TLA+. The single-machine checks still treat a local reply as an external input.

The [payment calculation](../04-bench/exp4-payments/README.md#prove-the-payment-calculation) is exported separately from the checked Gamma function. Lean checks the fee rule over the full admitted range. A changed call site still passes that helper proof. [Argument export](../compiler/README.md#checking-an-outgoing-argument) now covers the four outgoing order constructions against the original task inputs. The verification command also checks stored bank requests against the original order.

## What transferred to a file publisher

Keep one language with two ways to express control flow. The [publication task](../04-bench/exp5-publish/publish.gamma) reads sequentially. The [indexer](../04-bench/exp5-publish/indexer.gamma) tracks a queue, a conditional update and the uncertain result. Each suspends and resumes through the same machinery as payments.

The [comparison](../04-bench/generalization.md) supports three separate decisions.

1. Keep `enforce` close to the command and check it while values are available. Carry the original order and the current queue assignment across recovery. Use Lean for relationships worth proving for every admitted value.
2. Give the owner a short [policy](../04-bench/exp2-payout/payout.policy) over events. Require examples of desired work as well as invariants. Check client-visible results independently. A handler that disappears cannot enforce a predicate on its own execution.
3. Treat the number of workers, recipient semantics and explicit progress commitments as inputs to [composition](../compiler/README.md#checking-a-task-and-a-worker-together). Both a lost payment record and a lost publication were invisible under serialization.

This is a design recommendation for the tested class of durable programs. The [cost of the external checks](../04-bench/generalization.md#what-still-costs-too-much) makes authoring and reviewing them a major outstanding problem.

## What CI must tell the developer

Use one verification command locally and in CI. A failure should name the promise, show the relevant Gamma source and the shortest available sequence of events, and provide a replay command. Publish machine-readable results for editors and pull requests alongside the human report.

Separate static errors, bounded TLC results, checked proofs, observed integration behavior and unverified claims. Show bounds and external assumptions. A model that omits the receipt field cannot establish who received that receipt. The [verification plan](gamma-verification.md) covers proof audits, fault injection, compatibility and release checks. The [current command](../scripts/verify.mjs) produces `summary.md`, checked JSON reports and replay artifacts. Its checks assume a trusted compiler, runtime and configured evidence providers.

## Next recovery question

Suppose a bank never received a payment. A lookup says `NotFound`. A second possibility looks identical to Gamma. The original request is still in transit and will settle later. In the [current task](../04-bench/exp4-payments/payout.gamma) both cases keep looking. This avoids an unjustified second post but can leave the caller waiting indefinitely.

[The upgrade experiment](../journal/2026-12-14-identical-lookups.md) now runs both histories. The first hundred lookups and public observations are identical. If a transport can deliver the original twice, the bank has to remember its decision through the last possible delivery. [The restore experiment](../journal/2026-12-14-not-yet.md) also shows that simply asking the recipient again cannot justify cancellation. A shared durable choice works for those schedules if the receiver honors it.

Next, give every unresolved ticket a visible owner. Compare a recipient's permanent refusal of the old command with a durable handoff of responsibility for reconciliation. Include interruption after reserving execution but before applying the effect. Require at most one settlement and reject any final refusal followed by a late debit. State the availability and retention assumptions needed for eventual resolution. A model that assumes a successful lookup cannot decide this question.

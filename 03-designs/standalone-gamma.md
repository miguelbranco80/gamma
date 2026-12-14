# Standalone Gamma

**Decision confirmed 14 December 2026.** Gamma is a standalone programming language for writing safe software. Developers write the program once in `.gamma`. The compiler, verification tools and integrations ship together. Embedding means calling compiled Gamma from another application. Host-language builders, macros and embedded dialects are out of scope.

The existing [compiler](../compiler/README.md) already accepts standalone source. The [shared decision tree](../compiler/src/decision.rs) now feeds both code generators for existing machines. The milestones below describe the remaining work. The [last experiment](../04-bench/exp3-embedding/README.md) began with thirteen handwritten Rust rules. The [new application](../04-bench/exp4-payments/README.md) derives its decisions from Gamma source.

## One program, two ways to run it

| Who owns the application? | What the developer does | What Gamma must provide |
|---|---|---|
| An existing application | Import generated bindings, call a pure function or submit a payout and reopen the ticket after a restart. | Typed arguments and results, stable client versions, scoped request identity and an explicit way to start and stop recovery. |
| Gamma | Run a Gamma entry point that serves requests and calls external services through declared interfaces. | A runner that owns startup, recovery, scheduling and shutdown. Supply implementations of external operations through configuration. |

Start with TypeScript as the first integration. Both modes run the same compiled payment logic. The owner of the process determines who drives recovery. A deployment must identify that owner. A caller disconnecting cannot silently discard accepted work.

Keep the public interfaces small. Ordinary functions return values. Long-running calls return durable tickets with status and cancellation. External adapters implement declared operations with typed replies, timeouts and correlation to the original command. Observability hooks receive events for logs, metrics and traces. Giving a hook the ability to change a decision makes it part of the program's trusted inputs.

## First compiler change

Start with one real failure in [PayoutFlow](../04-bench/exp2-payout/payout.gamma). Budget fails while the compliance check is still running. Gamma must cancel that check, wait for it to finish and then reject the payout. [Extracting a helper](../journal/2026-12-13-extracting-a-helper.md) made the current exporter forget the intended rejection even though the executable preserved it.

1. Reproduce that disagreement in a small `.gamma` regression. Keep the inline and helper forms as equivalent programs.
2. Use the existing parser and checker. Translate this path once into typed decisions that retain source locations, the trigger, guards, live obligations, destination and ordered commands. Have execution and TLA+ generation consume those decisions. Start with the smallest complete machine that covers this path.
3. Compare the committed SQLite trace with the generated model and an independent expectation. Both source forms must reach rejection after draining. Change the destination to cancellation and require the independently specified rejection rule to fail. Remove the wait and require the ownership check to reject it.
4. Surface unsupported constructs with the relevant source location and affected claim. A required check with missing coverage must block CI.

The [regression](../journal/2026-12-14-drain-decision.md) and [verification report](../journal/2026-12-14-verification-report.md) implement this milestone. The [CI command](../scripts/verify.mjs) requires each named property and compares the regenerated source and model with the committed files. Scope is the drain decision and the stated model fragment. Receiver identity and retry policy still need independent tests.

## Next application milestone

We compiled the [payout and shared Writer example](composition-and-embedding.md) from Gamma source. A `task` suspends at `await` while an explicit `machine` handles overlapping writes. Each caller has a durable reply address. Keep the existing [Rust rules and TypeScript control](../04-bench/exp3-embedding/README.md) as independent comparisons.

The [process comparison](../04-bench/exp4-payments/README.md#compare-both-entry-points) runs both orders through the generated TypeScript binding and `gamma run`. It loses one bank acknowledgment, confirms the other entry first, restarts, upgrades and retries the original ticket. The two paths agree on public answers, saved commands and recipient histories. Injecting the other customer's ledger entry under the right bank posting reaches the independent evidence check and rolls back.

The [combined check](../04-bench/exp4-payments/README.md#model-the-participants-together) detects a broken transfer between participants. It samples compiled decisions for this application and provides the composition in TLA+. The single-machine checks still treat a local reply as an external input.

The [payment calculation](../04-bench/exp4-payments/README.md#prove-the-payment-calculation) is exported separately from the checked Gamma function. Lean checks the fee rule over the full admitted range. A changed call site still passes that helper proof. [Argument export](../compiler/README.md#checking-an-outgoing-argument) now covers the four outgoing order constructions against the original task inputs. The verification command also checks stored bank requests against the original order.

## What CI must tell the developer

Use one verification command locally and in CI. A failure should name the promise, show the relevant Gamma source and the shortest available sequence of events, and provide a replay command. Publish machine-readable results for editors and pull requests alongside the human report.

Separate static errors, bounded TLC results, checked proofs, observed integration behavior and unverified claims. Show bounds and external assumptions. A model that omits the receipt field cannot establish who received that receipt. The [verification plan](gamma-verification.md) covers proof audits, fault injection, compatibility and release checks.

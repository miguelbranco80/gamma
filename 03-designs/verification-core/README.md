# How Gamma should verify a program

**23 December.** [The next language plan](../contracts-and-identity.md) keeps this core. First let owner checks compare the state before a decision with the commands it issues.

**22 December.** The [rebuild](../rebuild-goals.md) separates owner requirements, proposals and concrete histories. See [the current responsibilities](adoption.md#decision-authority-22-december-2026) and [run the checks](../../04-bench/exp19-rebuild/README.md).

**21 December.** [The earlier criteria](../prototype-criteria.md) governed the [previous evaluation](../../04-bench/exp18-prototype/results.md). Both verification profiles and review now use the same [induction rule](../../compiler/bin/core/preservation.mjs). The [source projection](../../compiler/bin/core/source.mjs) allows more transitions than a particular runtime. Source proofs retain that broader scope. See [what was removed and how verdicts are reached](adoption.md#decision-authority-21-december-2026).

**Prototype, 20 December 2026.** See [what changed and what remains separate](adoption.md#prototype-decision-20-december-2026). The [experimental CLI](../../compiler/README.md#the-verification-core) and [first controls](../../04-bench/automatic/README.md#the-shared-verification-core) exercise the new path alongside the [existing checks](../../compiler/README.md). Treat the examples below as targets unless the implementation report names a result.

**Keep standalone Gamma and its state machines. Rebuild the verification layer in stages.** The first step needs no new language syntax.

Start with [Payout](payout.md) and [Writer](writer.md) for the code, or go straight to [what to keep and retire](adoption.md).

Take two questions a reviewer might ask.

- **Payout** can retry a payment. Could it issue a sixth request even if the field called `attempts` never exceeds five?
- **Writer** has two callers waiting for storage. Could both calls return to the right caller, but one receive the other caller's receipt?

Yes to both in a faulty implementation. Each question compares facts kept in **different places**. Compare committed commands with a counter. Compare the original queued work with a published answer. Deriving both sides of either check from the same mutable field makes the check worthless.

## The proposed split

```text
Gamma program  ─── checked lowering ───►  Decide(snapshot, input, clock)
                                               │
                          proposes a change or explains a failure
                                               │
runtime rules + external choices  ─────────► Step(world, choice)
                                               │
                           committed work, delays, failed attempts,
                           deliveries, effects, answers and recovery
                                               │
independent question  ─────────────────────► Observe(history)
                                               │
                              what follows, what failed, what is open
```

`Decide` already has a starting point in the [shared decision tree](../../compiler/src/decision.rs). `Step` gives the rules for composing decisions with a particular runtime and its environment. `Observe` lets us ask different questions of the same executions. The tools share these rules. The author maintains one executable program.

The code generator and verifier should use the same decisions. A separate check must be able to reject the translation they share. The [wrong wait experiment](../../journal/2026-12-18-a-receipt-from-the-wrong-wait.md) explains why.

| Who pays for the argument? | What they establish | Payout | Writer |
| --- | --- | --- | --- |
| Gamma maintainers, per language and backend version | Meaning of evaluation, resource use, lowering and generated execution | An overflowing deadline fails at the right expression | A reply consumes the intended outstanding call |
| Runtime maintainers, per storage and scheduler profile | Which steps, failures and observations a real runner can produce | A committed timer survives reopening or is legitimately cancelled | Answering a ticket and resuming the caller commit together |
| CI, per program and supported upgrade | Which of those legal executions satisfy the selected claims | Count payment requests through any number of other steps | Every answered ticket belongs to the admitted batch in order |
| Owner and integration, per service contract | Which outcomes matter and which evidence establishes them | Whose approval covers which amount, what the bank actually debited | Which storage result authorizes a reply, what happens if none exists |

One runtime argument lets the application forget internal database operations. It has to retain choices the application can observe. An approval can win a race with a due timer. A missing receipt can leave Writer waiting forever. Neither requires a faulty database.

## What a person would write

Keep runnable code and put the few independent promises where a reviewer can see them. These two declarations already appear in separate places in [Payout's policy](../../04-bench/exp2-payout/payout.policy).

```gamma
invariant payment_limit: always (sent(Bank.bank_payout) <= 5)
witness fifth_payment_request: sent(Bank.bank_payout) == 5
```

The first asks for a ceiling. The second catches a program that meets the ceiling by disabling retries. Neither asks a human to invent an induction argument, describe every crash or draw the product of two queues. Gamma should derive the arithmetic checks and propose the facts it needs about `attempts`. It should say when it cannot establish them.

The corresponding request for Writer is “return the receipt for the entry this caller submitted”. The queuing protocol already knows the ticket. The owner has to identify what **the same entry** means to storage. A generic checker cannot decide whether two equal submissions are two purchases or a duplicate of one purchase.

## Read the design

| Start with a question | Worked answer |
| --- | --- |
| What would I actually write? | [Payout](payout.md) and [Writer](writer.md) follow the existing Gamma code and its proposed checks. [Pi's larger Writer](pi-writer.md) exposes the remaining language and runtime decision |
| How do two programs share one verifier? | [Observing a history](observers.md) defines what to count, which identities to follow and how to handle missing evidence |
| What changes inside the verifier? | [Decisions](decisions.md) make failures explicit. [Safety obligations](obligations.md) give the induction and replay algorithm. [Runtime](runtime.md) separates reusable recovery laws from application choices |
| Is the TLA+ still readable? | [Temporal models](models.md) includes the complete 11-state approval race and the conditions for applying its conclusions |
| How would we ship a change? | [Upgrades](changes.md) checks in-flight work. [CI evidence](evidence.md) explains what each result can establish |
| What would we keep, and where would we start? | [Repository decisions and adoption criteria](adoption.md) maps the current components and defines when an older check can be removed |

The [earlier programming model](../decision-core.md), [release goals](../gamma-verification.md) and [evidence review](../verification-evidence.md) explain how we got here. The new comparative studies cover [proof and translation](../../02-studies/verifying-translations-and-loops.md), [recovery](../../02-studies/reusable-recovery-proofs.md) and [the original Writer incidents](../../02-studies/writer-observations.md).

## How to judge this design

Use one mechanism to construct obligations from every evaluated expression, every admitted start and every legal step. Use one mechanism to attach an independent observer to histories. Let specialized tools try to discharge those obligations. Keep proofs, finite checks, witnessed histories and gaps side by side.

I would reject the design if a new machine needed a verifier branch named after its states, if removing an unused comparison changed the meaning of a check, or if a proof of “five commands” could be shown to a reviewer as “one debit”.

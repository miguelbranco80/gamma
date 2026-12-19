# How Gamma should verify a program

**Design proposal, 19 December 2026.** The [current checks](../../compiler/README.md) still run as before. The examples below describe what a redesigned verifier would have to earn.

I would keep Gamma as a standalone language, keep the state machines, and replace how the verifier gets from the executable program to a claim. The first implementation should need **zero new Gamma syntax**.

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

`Decide` already has a starting point in the [shared decision tree](../../compiler/src/decision.rs). `Step` gives the rules for composing decisions with a particular runtime and its environment. `Observe` lets us ask different questions of the same executions. These are three interfaces in one meaning of the program. There is no second program for the author to maintain.

The side that generates executable code and the side that generates verification conditions should use the same decisions. A separate check must be able to reject the translation they share. The [wrong wait experiment](../../journal/2026-12-18-a-receipt-from-the-wrong-wait.md) explains why.

| Who pays for the argument? | What they establish | Payout | Writer |
| --- | --- | --- | --- |
| Gamma maintainers, per language and backend version | Meaning of evaluation, resource use, lowering and generated execution | An overflowing deadline fails at the right expression | A reply consumes the intended outstanding call |
| Runtime maintainers, per storage and scheduler profile | Which steps, failures and observations a real runner can produce | A committed timer survives reopening or is legitimately cancelled | Answering a ticket and resuming the caller commit together |
| CI, per program and supported upgrade | Which of those legal executions satisfy the selected claims | Count payment requests through any number of other steps | Every answered ticket belongs to the admitted batch in order |
| Owner and integration, per service contract | Which outcomes matter and which evidence establishes them | Whose approval covers which amount, what the bank actually debited | Which storage result authorizes a reply, what happens if none exists |

One runtime argument lets the application forget internal database operations. It has to retain choices the application can observe. An approval can win a race with a due timer. A missing receipt can leave Writer waiting forever. Neither requires a faulty database.

## What a person would write

Keep runnable code and put the few independent promises where a reviewer can see them. This is already valid in [Payout's policy](../../04-bench/exp2-payout/payout.policy).

```gamma
invariant payment_limit: always (sent(Bank.bank_payout) <= 5)
witness fifth_payment_request: sent(Bank.bank_payout) == 5
```

The first asks for a ceiling. The second catches a program that meets the ceiling by disabling retries. Neither asks a human to invent an induction argument, describe every crash or draw the product of two queues. Gamma should derive the arithmetic checks and propose the facts it needs about `attempts`. It should say when it cannot establish them.

The corresponding request for Writer is “return the receipt for the entry this caller submitted”. The queuing protocol already knows the ticket. The owner has to identify what **the same entry** means to storage. A generic checker cannot decide whether two equal submissions are two purchases or a duplicate of one purchase.

## Where to read next

- [The current evidence and where it drifts](../verification-evidence.md) gives the reason to replace the verifier in stages.
- [The programming model](../decision-core.md) explains the two ways to write executable decisions. [The earlier CI proposal](../gamma-verification.md) gives the release goals.
- [What solvers can supply](../../02-studies/verifying-translations-and-loops.md) and [which crashes can be hidden](../../02-studies/reusable-recovery-proofs.md) compare the research behind the split.

- [Which program did we check?](decisions.md) defines individual decisions, failed evaluations, resource identity and independent translation checks.

- [Which crashes can Gamma hide?](runtime.md) states the reusable runtime contract and the extra argument needed for progress.

- [How does one algorithm cover different machines?](obligations.md) works through instance admission, induction, failure and replay on an integer loop.

- [Payout from code to evidence](payout.md) derives the five-request limit and shows how a deferred approval, upgrade or late bank copy changes the question.

- [Writer and two waiting callers](writer.md) follows the runnable ledger queue through partial confirmation, rollback and a missing write.

- [Beyond two entries, Pi's Writer](pi-writer.md) separates the proof of a batch function from the ordering of callbacks, receipts and failure.

- [From the same steps to readable TLA+](models.md) shows the approval race and the conditions for transferring safety, progress and examples.

- [Does an upgrade preserve the promise?](changes.md) applies the same rules to two versions, an in-flight payment and a partially answered batch.

- [What should CI tell a reviewer?](evidence.md) defines the evidence required to support each conclusion and the rules for combining results.

## How to judge this design

Use one mechanism to construct obligations from every evaluated expression, every admitted start and every legal step. Use one mechanism to attach an independent observer to histories. Let specialized tools try to discharge those obligations. Keep proofs, finite checks, witnessed histories and gaps side by side.

I would reject the design if a new machine needed a verifier branch named after its states, if removing an unused comparison changed the meaning of a check, or if a proof of “five commands” could be shown to a reviewer as “one debit”.

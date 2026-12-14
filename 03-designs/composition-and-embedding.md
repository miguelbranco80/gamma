# One payment service inside a TypeScript application

**Design sketch · 14 December 2026.** The question is whether a developer can move a risky operation into Gamma without rewriting their service. Read the public promise and both sides of the call first. These are proposed interfaces. The [current compiler](../QUICKSTART.md) does not accept this application. [Jump to the findings and recommendation](#what-i-would-build-next).

## What does the caller get?

The host authenticates a customer. That customer and a client request ID name one payout for the lifetime of this study. The same ID under a different customer is independent. Starting again with the identical order returns the same ticket. Changing the payee, currency or gross amount is a conflict. A ticket identifies work. Possessing its ID confers no authority to read or cancel it.

For this example take a fee of one percent rounded down in cents. A gross amount of 10,001 means 100 for the platform and 9,901 sent to the beneficiary. Authorization covers that exact split. The example starts with the [earlier checks and approval](payout-contract.md) behind a trusted interface. Only the authorization commit gives the task authority to pay.

| Evidence committed for this request | Original client | New client |
|---|---|---|
| Accepted or bank result unknown | Pending | Pending |
| Matching bank receipt, ledger outstanding | Pending | Posted with bank receipt |
| Both matching receipts | Paid with bank receipt | Paid with both receipts |
| Cancellation accepted before authorization | Cancelled | Cancelled |

Keep the existing response shape on retries, even after deployment. Here `Pending` means *the service is still responsible*. It never means *safe to try again with a new ID*. A payment with a confirmed posting cannot turn into a rejection. Cancellation after authorization is too late even if the worker has yet to call the bank. An HTTP disconnect never cancels a payout.

## What I would write in TypeScript

```ts
// Existing service. The host owns routing, authentication and HTTP policy.
const payments = await PaymentService.open({ store, bank, storage, approvals })

app.post("/payouts", async (req, res) => {
  const customer = await authenticate(req)
  const order = parseOrder(req.body)
  const ticket = await payments.for(customer).submit(order)
  res.json(await ticket.status("v1"))
})

app.get("/payouts/:id", async (req, res) => {
  const customer = await authenticate(req)
  const ticket = await payments.for(customer).resume(req.params.id)
  res.json(await ticket.status("v2"))
})
```

These would be generated bindings. Map invalid input, conflict and missing ticket to the host's existing error policy. Store the typed event and ticket before resolving `submit`. The binding can expose `cancel(id)` as an explicit request. Calling `resume` reads existing work and never starts a task. A worker scans the durable store on startup and after each commit. The HTTP process may disappear between any two calls.

Adopt gradually. First import just `fee(gross)` as a checked integer calculation. Next use `payout.start(scope, order)` and reopen the ticket by scoped ID. That binding still needs durable admission, recovery and a Writer. Finally use the service to own admission, cancellation and versioned replies across all tasks. Expose the same registry to both entry points or choose one at deployment. Two registries for one bank operation defeat the guarantee.

## What I would write in Gamma

```gamma
fn fee(gross: Cents) -> Cents {
    return gross / 100
}

machine PaymentService uses Requests, Approvals, Bank, Ledger {
    state Running {
        on Submit(customer, order) {
            let request = Requests.admit(customer, order)?
            if request.isNew {
                start payout(request) using Approvals, Bank, Ledger
            }
            reply request.ticket
        }

        on Cancel(customer, id) {
            reply Requests.cancelBeforeOpen(customer, id)
        }
    }
}

task payout(request: Request) -> PayoutResult uses Approvals, Bank, Ledger {
    let order = request.order
    let split = split(order.gross, fee(order.gross))?
    let permit = (await Approvals.open(request, split))?
    let posting = await Bank.settle(permit)
    let entry = await Ledger.record(posting, split)
    return Paid(posting.receipt, entry.receipt)
}
```

Here `split` and `fee` are pure. An admitted order makes the split valid. `open` checks the evidence and races cancellation in the same store. `settle` owns uncertainty until there is a matching posting, using lookup when an acknowledgment is lost. This slice assumes eventual success for authorized payments. The full [settlement design](gamma-from-scratch.md#open-the-part-that-can-move-money) also needs refusal and review. The stored posting makes `Posted` observable in the same commit that transfers the work to Ledger. A task never returns a negative result on an inconclusive write.

```gamma
machine Ledger uses Storage, Batches {
    state Running {
        on Record(posting, split, replyTo) {
            Batches.enqueue(posting, split, replyTo)
        }

        on Flush {
            let batch = Batches.takeReady()
            Storage.write(batch)
        }

        on Storage.progress(batch, receipt) {
            let head = batch.confirmNext(receipt)?
            reply head.replyTo with Recorded(receipt)
        }

        on Storage.uncertain(batch) {
            Storage.watch(batch.remaining())
        }
    }
}
```

Each call to `Ledger.record` supplies a single-use reply address. Writer holds the original ordered entries and their addresses, even when the storage call fails partway through. In this specialization of [Writer](decision-core.md#what-classify-means), the pure classification is small enough to show separately.

```gamma
fn classify(head: Entry, receipt: Receipt) -> Decision {
    if receipt.operation != head.operation { return Investigate }
    if receipt.posting != head.posting { return Investigate }
    return Confirm
}
```

`confirmNext` takes the saved head only on `Confirm` and records conflicting evidence for investigation otherwise. A receipt for a later part cannot discharge an earlier part. The storage contract here supplies ordered, final, individually attributable receipts and replay by original operation. A count, bare rejection or timeout cannot close the suffix. Without replay, the suffix needs a durable operator case. Generic Writer's held edits and reads have different rules.

## Where the commits are

| One atomic decision | What survives a crash |
|---|---|
| Accept | Original intent, ticket and task waiting for authorization |
| Authorize or cancel | Either a bank operation and command, or a final cancellation without a command |
| Lose acknowledgment | Responsibility for lookup of the same operation |
| Confirm posting | Bank receipt, suspended caller and queued ledger entry together |
| Flush | Ordered batch, immutable routes and write command together |
| Confirm one entry | Consume only its reply address, save its answer, retain the remaining batch |
| Lose storage response | Keep the original identity and watch the unfinished suffix |

A handler finishes in one transaction. A task can span many. A pure function cannot send anything. Transport happens outside these commits. A crash after a remote effect but before its local receipt requires stable operation IDs, provider deduplication and evidence replay. An in-process host with direct write access to the store or unrestricted credentials remains trusted.

An existing orders table introduces a **second commit**. Suppose the host sets `submitted` in its own database and crashes before calling Gamma. No task owns the request. Reverse those operations and a bank payment can exist while the host still says “draft”. Choose one authoritative acceptance record. If the host must own it, commit an outbox row with the order, deliver the stable request to Gamma until acknowledged and reconcile both sides. A TypeScript type cannot join two transactions.

## A timeline to falsify

1. A and B submit the same ID and gross amount under different customers. Both authorize.
2. The bank posts A. Its acknowledgment is lost. B gets its acknowledgment. Lookup recovers A's posting. Both tasks await the same Writer.
3. Flush B then A together. Storage confirms B and stops replying. B is paid. A's task still owns the promise to its caller. Writer owns the outstanding entry.
4. Restart and upgrade. A retries through v1 and still sees `Pending`. The new client sees `Posted`. A cancellation is too late. Neither client may trigger a new payment.
5. Replay B's receipt, then deliver A's. Only the latter can finish A. Both clients get their own receipts. Also test the opposite order and a crash on either side of each commit.

## What I would build next

**Keep functions, tasks and machines together. Build the first integration as a small TypeScript library backed by the decision core. Defer a compiler rebuild.** The [executable study](../04-bench/exp3-embedding/README.md) found a reason to model the shared Writer, and no evidence yet that a new language handles the host boundary better.

- **Inside the application**, a task can read as a sequence while Writer arbitrates several callers. The crucial shared update is the transfer of the head on a partial confirmation. Forget it and one task can wait forever. TLC caught that edit. A small Lean proof checks the order of the remaining callers for an arbitrary list. The application source above still needs a checked lowering.
- **At admission**, placing a task call beside an existing database commit leaves two independent failure windows. Both occurred in the [host probe](../04-bench/exp3-embedding/README.md#what-still-breaks-outside-the-model). Offer two explicit integration paths. Let Gamma own acceptance and issue the ticket directly, or let the existing host persist a delivery in the same transaction as its order. A host-owned submission gets a local acknowledgment first. It only gets a Gamma ticket once delivery succeeds.
- **At completion**, the adapter handed A the wrong ledger entry despite matching the operation and posting. [Five scripted releases](../04-bench/exp3-embedding/README.md#five-scripted-releases) changed what callers received while leaving the Rust graph identical. Require a checked, opaque confirmation at the worker boundary. Keep raw confirmation private. Validate the full evidence against an authoritative source, or document exactly which provider statement must be trusted. If the evidence is inconclusive, keep the obligation live.

Here is the additional TypeScript I would want when the host already owns the order transaction. This is a proposal. The executable probe uses explicit SQLite statements.

```ts
await shop.transaction(async tx => {
  await orders.markSubmitted(tx, customer, order.id)
  await payments.enqueue(tx, customer, order)
})
```

Both writes use the same host transaction. A dispatcher retries the original request until it has recorded the returned ticket. A trusted adapter verifies ledger evidence before submitting it. An application holding the public ticket can ask for status or request cancellation. It has no method for manufacturing a receipt. An in-process host with raw credentials can still bypass this discipline.

Use the [verification plan’s coverage check](gamma-verification.md#where-i-would-use-tla). If the public answer gains a field like the R5 reference and the model cannot represent it, mark that claim unverified by TLC. Keep external observations in CI even when graph comparison and local proofs pass.

**Decision still open.** Try implementing the same interface as a library and as generated bindings. Require an actual source change to flow through execution and the model. Repeat the [agent maintenance comparison](../04-bench/agent-maintenance.md) with fresh editors, including host code and review time. A compiler earns its cost if it prevents mistakes the library still permits, without pushing more unverified code into the host. The current trials used a hand lowering, scheduled workers and scripted edits.

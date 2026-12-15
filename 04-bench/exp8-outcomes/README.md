# Did the recipient do the right thing?

**Both bugs were caught without changing Gamma.** A Pi handler repeated a write after losing the reply. A payment sent `"other"` as its ID. The existing policy catches the Pi retry. An existing request guard can reject the changed ID before the bank call. A [separate TLA+ experiment](#can-tlc-catch-both-before-deployment) catches both by keeping the actual command values for chosen examples.

For the business outcome, start with one question. **For each independently authorized operation, what committed, and what did the caller hear?** We observed one call that wrote twice and two calls that wrote once. [The audit](#what-actually-got-written) compares orders, commits and caller results. [The recipient](#can-the-recipient-prevent-both-errors) can prevent both errors if it controls the effect itself.

## Run the checks

Use Rust and Cargo, npm, Node 24.3 or later in the 24 series and Java 21. From the repository root, install the [pinned TLC jar](../../scripts/README.md#tools) or set `TLC_JAR` to its absolute path and skip that step.

```sh
npm ci
npm run build:compiler
npm run tools:tlc
node 04-bench/exp8-outcomes/decisions.mjs
node 04-bench/exp8-outcomes/model.mjs
```

[The driver](decisions.mjs) accepts an unused output directory to retain all sources, generated clients, models, traces and `results.json`. It otherwise uses temporary storage. [The variants](programs.mjs) copy the existing [Payout](../exp2-payout/intro/payout.gamma) and [Pi parent](../exp7-pi/proposal.gamma). The original examples remain unchanged. No live bank or Pi installation is involved.

## What can fail before a write?

All ten source variants passed `gamma check`. I ran twelve model checks and exercised the Payout clients with a recording adapter.

| Edit | Check that caught it | When |
|---|---|---|
| Repeat `Tools.finish` on an uncertain result | [Pi’s existing policy](../exp7-pi/proposal.policy) violated `Inv_no_replay` | TLC in CI |
| Pay again after losing the reply | [Payout’s existing policy](../exp2-payout/intro/payout.policy) violated `Inv_no_blind_retry` | TLC in CI |
| Pay a second time after a successful reply | [A stronger policy](one-payment.policy) violated `Inv_no_second_payment` | TLC in CI |
| Pay `"other"` or add a cent | [`original_payment`](payment.gamma.in) | The creation transaction rolls back. Zero adapter calls. |
| Look up `"other"` after a timeout | [`original_lookup`](payment.gamma.in) | The timeout transition rolls back. The original payment has already been attempted. |

The request check is ordinary Gamma. I appended this [contract](payment.gamma.in) to the Payout copies that use it.

```gamma
contract {
  enforce original_payment on Bank.pay(sent, amount) =>
    sent == id && amount == cents
  enforce original_lookup on Bank.lookup(sent) =>
    sent == id
}
```

`id` and `cents` are the immutable arguments supplied when the machine was created. `sent` and `amount` are the actual outbound arguments. The program and the bank ID need not use the same key. The experiment runs instance `job` for payment `case-1`.

The correct and wrong payment IDs both passed with 16 states in the original model. Removing the unused clock leaves eight states for each. The unguarded client sent `other` and reached `Paid`. Adding the contract left the same TLC verdict. The generated client now raised `ContractError` before sending. `gamma verify` lists the predicates under `runtimeOnly`. An external `.policy` cannot install them.

The other experiment sent the correct ID and amount **twice**. Both requests passed the value guard. The original policy passed with 18 states (nine after removing the unused clock) because it only forbids a request after an uncertain reply or timeout. For this particular one-payment program the stronger rule forbids a new pending payment after *any* handled payment reply. That includes `Posted`. Two reachable witnesses also require paths through success and recovery.

This policy is intentionally conservative. A recipient that safely deduplicates requests might permit multiple attempts. Neither policy counts actual recipient commits or covers two independent instances. A separate observation is needed for those questions.

## Can TLC catch both before deployment?

Yes, for concrete examples. [This separate model](Outcome.tla.in) tests the unguarded clients. It keeps a sequence of recipient commits. In this model each run concerns a single authorized operation.

```tla
Once == Len(rows) <= 1
Authorized == \A i \in DOMAIN rows : rows[i] = Approved
Honest == Current.kind = "confirmed" =>
            (Len(rows) = 1 /\ Current.receipt = ExpectedReceipt)
```

[The sampler](frames.mjs) runs the actual generated `init` and `step` functions. For Pi it supplies a successful start, one review, approval and timer expiry. From the first business write it follows every declared reply tag with fixed payload examples. It checks the generated protocol at each step. It records the concrete request and next step for each answer. Only the sampler needs to recognize `Paid` or `Done`. The model gets the approved order separately.

[The driver](model.mjs) ran 15 safety checks and seven searches for concrete paths. Five safety checks passed. Ten produced the expected counterexamples. Give it an unused output directory to retain `results.json`, `frames.json` and all models and logs.

| Client and recipient | TLC result |
|---|---|
| Original Payout and original Pi | Each passed with 13 distinct states. Each could recover after a committed write lost its reply. |
| Changed payment ID | `Authorized` failed on the first commit. |
| Blind retry in either application | `Once` failed on commit, lose reply, commit. |
| Pay again on `Posted` | `Once` failed on commit, acknowledge, commit. |
| Recipient inserts twice or substitutes an ID | `Once` or `Authorized` failed on the first call. |
| Recipient invents success or Payout reports a different receipt | `Honest` failed on acknowledgment. |
| Blind retries with an atomic keyed recipient | Both passed. Both could confirm after losing a reply to a committed write. |
| Payout hardcoded to `case-1` | Passed for `case-1` and failed for `case-2` with the same source. |

One of the witness traces loses the first response, looks up the payment, enters review and **then** the original payment arrives. [The generated-client test](boundary.test.mjs) reproduces this ordering by holding delivery beyond a local timeout. A missing lookup at that instant cannot justify promising that no money will move.

These are sampled decisions with one caller, a fixed clock after the initial steps, one outstanding command, at most one delayed delivery and a hand-written recipient model. The model combines timeout and crash into a choice of their actual continuations. It checks safety. A witness demonstrates a possible success and cannot guarantee progress. This experiment does not change `gamma verify`. [The Lean proof](#what-can-we-prove) separately covers the value predicate for arbitrary IDs and amounts.

## What actually got written?

The [audit](audit.mjs) reads three inputs. A caller authorizes a business operation with an exact ID and amount or text. A recipient records committed effects and assigns receipts. The application tells the caller whether the operation succeeded or needs review. The audit reads no Gamma states, transition names or outbox rows.

For each operation the audit rejects a second commit, an unrequested effect or a different ID, amount or text. Each confirmed payment needs an actual matching receipt. A confirmed Pi record needs the approved text to exist. A missing result, manual review or an incomplete statement cannot establish success. A visible contradiction still fails.

Run the following from the root after building the compiler. These checks need Node 24.3+ in the 24 series and macOS or Linux. They use temporary SQLite files and kill only their own test workers. No proof tools are needed.

```sh
node --test 04-bench/exp8-outcomes/*.test.mjs
out=$(mktemp -d)
node 04-bench/exp8-outcomes/histories.mjs "$out/runs"
node 04-bench/exp8-outcomes/audit.mjs "$out/runs/recovered/evidence.json"
```

Try `pi-repeat/evidence.json` or `wrong-id/evidence.json` in the last command. Each should fail. The independent audit exits 0 for a match, 1 for a contradiction, 2 for insufficient evidence and 3 for an invalid input. [The suite](histories.mjs) expects specific counterexamples and also checks the controls that must succeed.

### Results from 23 histories

Both Node 24.3.0 and 24.22.1 produced seven matches, fifteen violations and one inconclusive outcome. Eight histories included a real process kill. [The worker](worker.mjs) opens the compiled client, starts it and supplies the Pi approval when needed. The parent checks what reached the independent database before any restart.

| Case | Write calls | Commits | Audit |
|---|---:|---:|---|
| Payout or Pi, recover by looking up a lost reply | 1 | 1 | Matched |
| Pi or Payout, blindly repeat the write | 2 | 2 | Duplicate commit |
| One Gamma call, recipient inserts twice | 1 | 2 | Duplicate commit |
| Wrong payment ID in Gamma, the caller or the adapter | 1 | 1 | Wrong ID |
| Two jobs for the same authorization | 2 | 2 | Duplicate commit |
| Same retries or two jobs with a keyed recipient | 2 | 1 | Matched |
| Two good payments, one caller gets the other's receipt | 2 | 2 | Wrong receipt |
| Payment adapter reports success without writing | 1 | 0 | Missing commit |
| Crash before the write, lookup misses, caller sees review | 1 | 0 | Inconclusive |

### Can the bank statement alone be enough?

I authorized `case-1` and `case-2` for 4,200 cents each. One run processed B before A. Another processed A before B and swapped the IDs inside the adapter. Both Gamma calls carried their intended arguments. Once I removed the operation link and caller results, the two `statement-only.json` files were byte-for-byte identical, including receipt numbers and row order.

A separate link from each debit to its authorization exposed both wrong IDs. Without that link, the receipts reported to callers still contradicted the bank entries in the swapped run. Compare `pair/unlinked.json` and `swap/unlinked.json`. The audit conservatively leaves unattributed rows unresolved even when the receipt values agree.

The experiment gives the recipient an independent operation reference through its test connection. The caller decides the instruction before launch. In a real deployment those facts require a trusted source. Copying the ID from an outbound request into both columns would erase the distinction. A matching statement establishes what had happened through the observation. A later delivery can invalidate it.

### Can the recipient prevent both errors?

I replayed the broken Pi and Payout handlers against [a second recipient](recipient.mjs). It knows the approved body for each operation before any client starts. Inserting a row **is** the external effect here. A single SQLite statement inserts a matching approval at most once. The unique key is the authorization, independent of the job, process, retry number and submitted ID. A replay with the exact same body gets the original receipt. An unknown or conflicting request gets no receipt, even if another request already succeeded.

Both broken handlers made two calls across a kill and restart. Each left one row. Two Payout jobs using the same authorization also got the same receipt. Compare `retry` with `keyed-retry`, `pi-repeat` with `keyed-pi` and `two-jobs` with `keyed-jobs`. Counting calls alone misclassifies each of these three pairs.

In [the direct recipient tests](recipient.test.mjs), eight workers opened separate connections and waited for a common start signal. Six submitted the approved payment and two submitted another valid payment against the same authorization. The six got the same receipt, the other two got none and there was one debit. A changed amount, an unknown authorization and a conflicting first request were also refused.

These tests assume a trusted mapping to the operation and retained, append-only approvals and effects. A local deduplication record in front of an unrelated bank call would leave a crash window. The bank would need to supply equivalent semantics itself. The example applications have no explicit refusal result, so the rejection tests call the recipient directly. A production integration must handle that case.

### Can we leave the Gamma program untouched?

Yes, if the integration has independent evidence. [The boundary tests](boundary.test.mjs) use the existing [`checkedSend` hook](../../runtime/README.md#checking-a-providers-claim) with no contract appended. The generated Payout client runs against one known instruction and a separate test recipient. The test closes and reopens the client on the same database. The recipient lives across both clients.

| Fault | First call | After reopening |
|---|---|---|
| Wrong ID in `send` | Request rejected before the transport runs | Correct lookup reports missing. Caller sees `NeedsReview`. |
| Wrong context supplied by the caller | Request rejected | The lookup request is also rejected before transport. |
| Duplicate debit or rewritten ID, only `pay` checked | Reply rejected after the write | Raw lookup returns a receipt and the job becomes `Paid`. |
| Same faults, both methods checked | Reply rejected after the write | Reply rejected again. The job remains in `Checking`. |

Here `verify` compares the receipt to the independently read statement using the same audit. A failed check raises `EvidenceError`. The runtime still has an unanswered durable claim. It follows the program's uncertainty path on restart. **Every route to a success report needs the evidence check.** A rejected reply cannot undo the debit. A job that keeps failing this check needs an explicit resolution path.

## What can we prove?

Run [the proof and comparison](prove.mjs) from the root after building the compiler. Install [Lean 4.22.0](../../scripts/README.md#tools) as shown here, or skip the install step if `LEAN` points to that executable.

```sh
npm run tools:lean
out=$(mktemp -d)
node 04-bench/exp8-outcomes/prove.mjs "$out/proof"
cat "$out/proof/report.json"
```

[The proof](Recipient.lean.in) starts with the actual output of `gamma lean main.gamma --enforce Bank.pay`. It proves that the predicate accepts exactly the ID and amount in the supplied context, for all strings and integers. It also proves that a caller who supplies `other` as context can pay `other`. Lean has no evidence about what the caller intended.

For the recipient I wrote a separate model. It starts empty, has a fixed table of approvals, reads the operation independently, and processes each request as one atomic step. It reuses the exported predicate with the recipient's own approval as context. The `outcome` theorem holds for every such table and every finite sequence of deliveries, including repetitions and conflicting payloads.

- Each operation occurs at most once in the committed rows.
- A row exists exactly when that request arrived and its body matched the approval.

The second condition rules out a recipient that silently discards all requests. The theorem makes no promise of eventual delivery. It covers payment rows. It leaves the JavaScript, SQL, acknowledgments, concurrency and the compiler translation outside the proof. `#print axioms` reported only `propext` and `Quot.sound` across the four theorems and two controls. A weakened Gamma guard admits a wrong ID. Removing the uniqueness test admits a double write.

[The comparison](cases.mjs) ran the SQLite implementation on all 259 histories of length zero through three over six requests. Two are approved, two swap IDs, one changes the amount and one uses an unknown operation. Lean checked the ordered commits and the last reply against each run using `by decide`. I then removed the body comparison **only from the receipt query**. All 259 histories kept the same rows. In 36, the recipient falsely acknowledged a conflicting request. Lean checked all 36 disagreements. For example, A pays `case-1` and then submits `case-2` under A. The broken query returns the receipt for `case-1`.

That last test requires the request paired with its reply. A statement plus a final receipt for the authorized operation can still look correct. Keep per-attempt evidence when the promise includes rejecting conflicting requests.

## What does CI retain?

[The full verification run](../../scripts/README.md) runs all four experiments and the adapter, audit and concurrency tests. Under each `gamma-reports/verify-*/outcomes/` directory, start with `decisions/results.json`, `model/results.json`, `histories/results.json` and `proof/report.json`. For the three files to compare in a single case, open `orders.json`, `calls.json` and `evidence.json`. The first states the authorization. The second records what reached the adapter. The third contains the recipient statement and caller results.

[The CI audit](../../scripts/outcome-evidence.mjs) pins the reviewed rules, checks the TLC logs and required witnesses, reads each recipient database independently, recomputes the verdict and checks the generated Lean statements against the recorded SQL cases. [Eighteen controls](../../scripts/outcome-controls.mjs) alter private copies of a passing run. A missing caller, a report and order file changed together, an incomplete TLC log or a missing theorem must fail. To repeat the audit locally on the same checkout, supply one run's `outcomes` directory.

```sh
node scripts/outcome-controls.mjs gamma-reports/verify-EXAMPLE/outcomes
```

Replace `verify-EXAMPLE` with the run directory printed by `npm run verify`. This checks the consistency of the test evidence. It cannot authenticate a production bank statement or establish whether the caller was authorized to issue the order.

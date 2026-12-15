# Publish a file without overwriting somebody else's edit

An editor reads the current revision of a channel, edits a file and submits it against that base. A competing publisher can win first. In that case the editor gets `Conflict` and the revision observed at the decision. Reusing the original author and request ID returns that same decision, even after the channel changes again.

## Run it

Use Node 24, npm, Rust and Git with `git init --initial-branch`. From the repository root, use a new temporary directory for the private bare repository and the SQLite ticket database.

```sh
npm ci
npm run build:compiler
npm --workspace gamma-exp5-publish run check:ts
npm --workspace gamma-exp5-publish test
cd 04-bench/exp5-publish
store=$(mktemp -d)
node file.ts init "$store"
printf 'first edition\n' > "$store/a"
printf 'second edition\n' > "$store/b"
node file.ts put "$store" alice 1 guide - "$store/a"
node file.ts put "$store" bob 1 guide - "$store/b"
base=$(node file.ts head "$store" guide)
node file.ts put "$store" bob 2 guide "$base" "$store/b"
node file.ts resume "$store" alice 1
node file.ts read "$store" guide
```

Expect `Published`, `Conflict`, `Published` and the first publication's original receipt. The final read prints `second edition`. Use `-` as the base of an empty channel. `read` writes raw bytes to stdout. `put` drives up to 64 rounds of outstanding work. If it exits with code 2, use `resume` with the same author and ID. `cancel` takes those same two arguments. Cancellation is possible only before committing to the local queue.

## How it works

1. [The CLI](file.ts) stages bytes under a Git blob ID. [Publish](publish.gamma) checks the object, then hands the exact edit to the shared [Catalog interface](protocol.gamma).
2. [Indexer](indexer.gamma) reads the head and decides whether the requested base matches. On a race it reads again. With an uncertain outcome it looks up the operation before attempting another conditional update.
3. [The Git recipient](archive.ts) stores the decision and file together in one commit. One conditional ref update publishes both. A conflict gets its own log entry and leaves the published channel unchanged. A successful publication gets a new revision even when old bytes return.
4. [The adapters](adapters.ts) read back the authoritative receipt and verify the file in an accepted commit. Gamma checks the original caller, the edit and the observed result. A fresh client can reopen the same database.

[The ref race](archive.test.ts) interleaves another commit between reading and updating the ref, then checks the saved bytes independently with Git. [The CLI test](file.test.ts) uses `gamma run` and the host binding on the same ticket database. It publishes bytes A, B and A again. The first revision of A is stale.

[Two processes with separate ticket databases](owners.test.ts) update the same Git ref. One completes between the other's commit creation and conditional update. Removing the expected old tip from the latter in a disposable copy makes both callers report success with only one decision left in the branch history. Both evidence verifiers are active throughout.

[Process tests](recovery.test.ts) stop a [child process](crash.ts) on either side of the Git update. They inspect SQLite, resume both clients, then deliver the original attempt late. The [comparison with payout](../../journal/2026-12-14-missing-write.md) explains why replay is possible here.

[Two equal submissions](recovery.test.ts) exercise a plausible false winner. Both clients can receive an answer about the right bytes and the right revision. Only one operation owns the decision. The normal verifier checks the stored Git decision and a control accepts every answer to show what breaks.

[A blind retry](../rounds.test.mjs) keeps proposing the original base after the branch moves. The worker saw a valid head once. Requiring only a lifetime read passes. Both [the corrected worker model](../../journal/2026-12-14-timeout-again.md) and the combined model detect the resulting loop. The Git test resumes the pending request after a restart.

The worker's [queue checks](../../journal/2026-12-14-the-next-caller.md) reject a changed destination before any file is published, including on reopened commands.

[`gamma observe`](../../compiler/README.md#checking-the-public-promise) checks the [public promise](promises.json) against [two edits](examples.json). The symbolic blob and revision labels represent distinct values in the finite model. The Git tests above use actual object IDs.

## Check the models

With the [TLC prerequisites](../../compiler/README.md#checking-a-contract), run these from this directory.

```sh
../../compiler/bin/gamma verify publish.gamma --policy publish.policy --require Live_finish_commit --require Reach_new_revision --require Reach_retained_revision
../../compiler/bin/gamma verify indexer.gamma --policy indexer.policy --require Live_check_write --require Reach_new_proposal
```

The [public policy](publish.policy) requires a positive inspection before the catalog decision. If a handled `Decided` has `accepted == true`, the answer must be `Published`. If false, it must be `Conflict`. Reporting either outcome requires the corresponding input. Both cases, cancellation and a missing object must be reachable. The [controls](../policy.test.mjs) change the private checkpoint, reverse the decision, skip the inspection and invent a success after timeout.

These rules check the status. Changing just `Some(rev)` to `Some("other")` still passes them. The [client check](../observations.test.mjs) catches this edit on the submitted examples. [CI](../../scripts/policies.mjs) also checks the actual input, history and public answer in each archived decision trace.

The [worker policy](indexer.policy) requires a handled head read after the repository moves, a lookup returns absent or the previous queued item is resolved. It requires examples of both retrying and handling a second edit. The policy observes reply order. The CAS at publication still has to check that the observed head is current.

The caller assumes [weak fairness of local replies](../../journal/2026-12-14-whose-progress.md). The worker checks that applying an edit leads to looking up the outcome or rereading the head. Neither single-machine model establishes that two editors finish together.

[Check both programs together](../../compiler/README.md#checking-a-task-and-a-worker-together) with [pair.json](pair.json). The [recipient model](recipient.tla.in) allows an applied change to survive a timeout or a crash. The [public invariants](public.tla.in) require a single winner and a corresponding record at the recipient. Both possible winners need a reachable history. Add `--independent --require StaleProposal` to the composition command to require a stale edit still awaiting a write after its peer has confirmed publication.

[A Lean proof](../request-proofs/README.md) checks arbitrary finite histories assuming the commit compares against the current revision and supplies a fresh revision. Lean also constructs one repeated-base history for each assumption removed.

## Scope

This is a local tool for a trusted directory. Author names are caller-supplied namespaces. The private history retains staged bytes and rejected submissions. Do not use it as a public Git repository. One process owns recovery of each SQLite database at a time. Independent clients can contend for the same Git ref. The recipient replays the history on reads, uses synchronous Git subprocesses with a 32 MiB output limit and keeps all objects. The tests target small files and short histories. They do not simulate power loss or establish filesystem durability.

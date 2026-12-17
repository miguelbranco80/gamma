# When does every issued write leave the queue?

Assume the oldest attempt eventually gets a reply or is cancelled by a
new entry. Pick any later attempt. Every time the oldest leaves, our
chosen attempt leaves too or has fewer older attempts in front of it.
A retry goes to the back. It cannot put a new obstacle in front.

[OrderedAttempts.lean](OrderedAttempts.lean) proves both directions for
infinite histories. This holds for every finite queue length, with no
bound on the number of steps or replacement requests.

- `Run.single_iff_fair` relates a single weak fairness clause to one clause
  per state tag. Weak fairness requires eventual service whenever service
  stays enabled. A tag change already retires the old queue.
- `Run.fair_iff_every` gives a settlement or cancellation of every original
  or subsequently issued attempt. `Run.gone` says it never returns.
  Conversely, eventual retirement supplies the required service.
- `Run.retained_iff` relates an attempt that stays forever to a point
  after which the queue remains active and no service occurs. For this
  extra negative statement we explicitly require a case split about
  future service. `Run.lasso_split` proves that split when service labels
  eventually repeat, even though fresh ticket numbers do not.

[Controls.lean](Controls.lean) shows why the assumptions matter. If
position two keeps replying and appending, position one can wait forever.
If position two keeps replying by entering a new state, even the same
tag, each entry cancels the oldest. Requiring a direct reply for position
one would then be too strong. When younger stays never append, any
reply suffices for the fairness test. Each younger stay shrinks the queue.

## What the theorem assumes

A ticket identifies a single issuance. Live tickets are distinct, and an
old ticket cannot be issued again. A stay removes the chosen ticket and
appends new ones. Entry removes the whole old queue before appending.
Stuttering preserves both the tag and the queue. The model uses position
zero for the first ticket, which corresponds to `__Slot1` in
[the TLA+ model](../../../compiler/src/codegen_tla.rs).

The theorem is about these rules. The [compiler checks](../../../compiler/src/verify/coverage/ordered.rs)
and [TLC controls](../ordered-fairness.test.mjs) test their relationship
to the executable program. Lean does not verify the compiler, SQLite,
scheduling, successful commits, real service, or recipient effects.
A run issuing fresh attempts forever can satisfy every condition.

## Run

From the repository root with Node 24 and Lean 4.22.0, run

```sh
npm run tools:lean
node 04-bench/parallel-replies/lean/audit.mjs
```

Alternatively set `LEAN` to an installed Lean 4.22.0 executable.
[The audit](audit.mjs) checks all thirteen axiom reports and requires
Lean to reject three changes. The changes count younger stays as service,
exclude younger entries from service and prepend retries.

# Which call answered?

[Race](race.gamma) sends two reads to a single method. Neither success carries a value. The first success wins. A timeout leaves the other read alone. If both time out, the machine waits for `Stop`.

From the repository root, use Node 24, the built compiler and TLC as in [the compiler guide](../../../compiler/README.md#checking-a-contract).

```sh
compiler/bin/gamma verify 04-bench/automatic/lanes/race.gamma --automatic
compiler/bin/gamma verify 04-bench/automatic/lanes/race.gamma --policy 04-bench/automatic/lanes/race.policy
node --test 04-bench/automatic/lanes/lanes.test.mjs
```

The first run needs no assertions. It finds seven control states. A success on either lane cancels the other read if it is still active. Each lane queues at most one request in this model. Both can be queued at once. The second run checks the [separate policy](race.policy). It reaches both timeout orders and checks the winner. Changing the right success to return `Left` produces the trace `Api.read.right::Ready → Left`.

The declaration `lanes(left, right)` gives `Api.read` two static routes. Use the full route in sends, handlers, counts, pending checks and enforcement. Generated clients call only `Api.read(args, ctx)`. Low-level outbox rows and reply events include the lane. SQLite checks the full route, attempt ID, instance and generation together. Changing an ordinary method to lanes or renaming a lane cannot reroute existing pending work. Check releases with `gamma compat` and drain incompatible work before switching.

The [tests](lanes.test.mjs) run the generated adapter with reversed replies after reopening SQLite. They also remove a route check in a disposable store. That mutation lets a reply for the right lane settle the left attempt. A separate write example can resend the same payload across lanes after a lost answer. The recovery sampler counts both deliveries at the same recipient.

## Limits

- The compiler expands a finite list of remote routes. Local calls and arbitrary sets of outstanding identities are outside this feature.
- [Counted reads](../../../QUICKSTART.md#two-requests-to-the-same-method) can share one handler. Taking away the lanes in Race still lets the model count two reads. Now `Right` is unreachable, even if the second request answers first. Overlapping writes and ambiguous retries still produce `E0804`.
- Request counts and retry paths refer to one named route. For remote writes, [the recipient analysis](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#how-many-different-requests-can-reach-one-recipient) also groups the routes by host method. Its conditional bounds cannot identify a business key or establish recipient deduplication.
- The single-request outcome, fixed-window, task argument and example composition tools cannot make lane-specific claims. A legacy two-part name cannot select one of these routes. `gamma audit` only sees the supplied external history.
- The [Lean certificate reader](../bounds/README.md) checks bounds for the archived graph. Named lanes retain distinct operations there.

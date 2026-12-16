# Pick up a parcel

This project uses the Gamma CLI from a checkout and Node 24 with npm. From the checkout, run `npm run build:compiler` and `export PATH="$PWD/compiler/bin:$PATH"` once. In this project run

```sh
npm start
npm test
gamma explain main.gamma Expected
```

The [machine](main.gamma) reacts to two events. [The caller](demo.mjs) tries to collect the parcel too early, records its shelf and then collects it. You should see `In transit` twice, then `B12`, then `Collected`. The demo uses an in-memory database. The [second test](pickup.test.mjs) closes a real database and opens the same file at another counter.

## Change the rules

Replace `ignore Collect` in `Expected` with `on Collect => { enter Collected("unknown") }`. Run `gamma check main.gamma` and `npm test`. The program compiles. The early pickup now fails the test. With Java 21 and TLC installed (`npm run tools:tlc` from the Gamma checkout), `npm run verify` checks the [owner policy](main.policy). It should report `Inv_arrive_first` and show the early `Collect`. Restore the original line. The policy also requires one successful path to collection.

## What if a shelf is called Collected?

Run `gamma review main.gamma --brief`. A shelf can have the same name as the final message. To keep the existing answer and also offer a clear completion signal, append this view to `main.gamma`.

```gamma
type PickupStatus { finished: Bool, shelf: Option<String> }

view v2 -> PickupStatus {
  Expected => PickupStatus { finished: false, shelf: None }
  Ready(shelf) => PickupStatus { finished: false, shelf: Some(shelf) }
  Collected(shelf) => PickupStatus { finished: true, shelf: Some(shelf) }
}
```

Run `gamma review main.gamma` again. The example for `v1` is still there. Gamma can now show that `v2.finished` separates every waiting state from completion. Run `npm run build` to expose `pickupViews.v2` to the caller.

## Adapt it

1. Add an event to `event`. Give each nonterminal state an `on`, `defer` or `ignore` rule for it. A handler like `on Arrive(e)` binds all the named fields in `e`.
2. Run `npm run build`. The generated TypeScript has a `createPickup` client and one method per event. Call `client.arrive(id, { shelf: "B12" })` from JavaScript as in the demo. Rename these imports if you rename the machine.
3. Read `client.get(id)`. It returns `null` for an unknown ID. Pass the saved `state` to `pickupViews.v1` for the public answer. A successful dispatch can include an ignored event, so check the result your caller actually relies on.
4. Keep the expected behavior in separate tests and policy. Rename required properties in `package.json` when changing the policy.

Keep `gamma` on your PATH and rebuild after moving this project. `gamma run` serves keyed tasks. An explicit machine like this one runs through its generated client.

# Two picking desks, one stock count

[Warehouse](app.gamma) manages one batch of a single SKU. Both picking desks
use the **same machine ID**. Each can hold a different quantity at the same
time. Whichever reservation commits first gets first choice. A desk must
cancel or fulfil its whole hold before taking another order. Fulfilment
records units taken from the batch. Physical shipping happens elsewhere.

## Try it

From the checkout root with Node 24, npm and Rust with Cargo, build the CLI
once with `npm run build:compiler`. Then check and build the program and try
one batch in memory.

```sh
src=04-bench/exp16-transfer/stock/app.gamma
compiler/bin/gamma check "$src"
out="$PWD/gamma-reports/trial16/stock"
mkdir -p "$out"
compiler/bin/gamma build "$src" "$out/stock.ts" --local
node --input-type=module - "$out/stock.ts" <<'JS'
import assert from "node:assert/strict";
const { createWarehouse, warehouseViews } = await import(process.argv[2]);
const client = createWarehouse({ db: ":memory:", externals: {} });
const id = "blue-cups";
try {
  client.create(id, { initial: 7 });
  function expect(step, result, available, fulfilled) {
    const book = warehouseViews.v1(step.state);
    assert.deepEqual([book.result, book.available, book.fulfilled],
                     [result, available, fulfilled]);
    console.log(book);
  }
  const a = { desk: 1, order: 8 };
  const b = { desk: 2, order: 8 };
  expect(client.reserve(id, { ...a, units: 4 }), "Held", 3, 0);
  expect(client.reserve(id, { ...b, units: 4 }), "Short", 3, 0);
  expect(client.reserve(id, { ...b, order: 9, units: 3 }), "Held", 0, 0);
  expect(client.cancel(id, a), "Cancelled", 4, 0);
  expect(client.cancel(id, a), "Duplicate", 4, 0);
  expect(client.fulfil(id, { desk: 2, order: 9 }), "Fulfilled", 4, 3);
} finally {
  await client.close();
}
JS
```

## Caller rules

Use a nonnegative safe integer for `initial`. Give each desk (1 or 2) its own
increasing positive order numbers. Quantities and order numbers must be
positive safe integers. A trusted caller routes events to the right batch and
desk and waits for a hold before sending its closing event.

Read `result` from the event's returned state. The view also gives the latest
ticket for each desk in `first` and `second`, including its order, requested
units and status. Both start `Empty` with zeroes and the batch starts `Ready`.

- A new order becomes `Held` if it fits. Otherwise it becomes `Short`, which
  consumes the number even if stock frees up later. Use a new number to retry.
  A newer order while that desk has a hold returns `Busy` and consumes nothing.
  Retrying it after the hold closes can succeed.
- Reserving the latest number again gives `Duplicate` for the same quantity
  or `Conflict` for a different quantity. Older numbers give `Stale`.
- Only the matching hold can become `Cancelled` or `Fulfilled`. Repeating
  that action gives `Duplicate`. Reversing it or closing a short order gives
  `Closed`. Any other number gives `Unknown`. An early close has no effect
  on future reservations.

For application retries send a fresh event. Reusing a transport event ID
can [skip the handler](../../../runtime/README.md#using-a-generated-client).
Use a database file and reopen the same instance for persistent stock.

## What should hold

After each commit, available units plus fulfilled units plus the quantities
of **only** the held tickets should equal the initial count. Neither desk
should be able to spend the other's hold. Closing twice should move units
once. The two latest tickets bound storage for the application and allow
old numbers to be rejected. There is no full order history or automatic
release of abandoned holds.

The [owner policy](intent.policy) asks whether reservations precede reported
closures and the relevant closing event has occurred since the last reservation.
This history cannot tie events to the same order or express conservation.
The [view rules](../../../QUICKSTART.md#public-views) also require literal
outputs or selected terminal matches for model checking. The service reads
its latest result from a live record, so even those ordering checks may be
unsupported. The syntax guide gave no keyed collection example, which led
to the two fixed desks. The runtime guide clarified how to read a result
at the time of dispatch. I checked and built the Gamma file locally. The
example also ran locally. See the [trial](../README.md) for policy results.

Run the [independent scenarios](../README.md#reproduce) from the repository root.

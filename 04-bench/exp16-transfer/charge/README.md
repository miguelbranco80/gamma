# One hour at an EV charger

[Charge](app.gamma) starts when an authorized car begins charging. One instance owns one session. The station controls power, enforces the physical one-hour cutoff independently and keeps the final cumulative meter reading for that session. Gamma requests a stop, reconciles the meter and settles the bill. A stopped host can deliver its alarm late.

## Check and build

From the repository root with Node 24, npm and Rust with Cargo, run

```sh
npm run build:compiler
app=04-bench/exp16-transfer/charge/app.gamma
mkdir -p gamma-reports/trial16/charge
compiler/bin/gamma check "$app"
compiler/bin/gamma build "$app" gamma-reports/trial16/charge/charge.ts --local
```

The source passed both CLI commands locally. The following is an expected scenario for a [generated client](../../../runtime/README.md#using-a-generated-client). The host supplies both adapters. The [trial](../README.md) uses simulated adapters.

## Drive a session

Use a unique session ID for both the instance and the provider key. Supply a nondecreasing clock and route authenticated events to the right instance, in order, with stable event IDs on redelivery. All readings are integer Wh from the same meter, between 0 and 10¹² inclusive, without rollover or reset. The station owns the opening and closing readings.

1. Open `createCharge` with SQLite and `externals: { Station, Billing }`. Call `client.create("s7", { session: "s7", opening: 40000 })`. Inspect `chargeViews.v1(client.get("s7").state)` after inputs and each `await client.runner.pump("s7")`. Alternatively call `client.start()` for automatic work. Close with `await client.close()`.
2. Call `client.sample("s7", { reading: 41100 })`, then `client.interrupted("s7")`. The phase stays `Active` with `interrupted: true`. Samples during interruption have no effect. A `restored` input at 41099 leaves the interruption in place. At 41200 it clears the flag. The original alarm remains due 3,600,000 ms from creation.
3. Call `client.stop("s7")` or pump at the limit, even while interrupted. A sample or restoration at or beyond the limit also requests a stop. Further telemetry cannot change the decision. Have `Station.stop({ session })` return `{ tag: "Acknowledged" }`. Even a timeout or crash leads to `Station.finalMeter({ session })`.
4. Return `{ tag: "Closed", value: { session: "s7", reading: 42500 } }`. At 35 cents/kWh, 2,500 Wh costs 87.5 cents. Round once, half up. Expect `Billing.debit({ invoice })` with `{ session: "s7", usageWh: 2500, cents: 88 }`. Return `{ tag: "Paid", value: invoice }` to reach `Paid`. The view keeps the computed invoice through billing and settlement.

## Recovery and limits

- An open session (`Open`), a meter timeout, a wrong session or a final reading below the highest accepted reading leads to `NeedMeter`. An operator can resolve the physical stop and call `client.recheck("s7")` to read again. No estimate is billed. Zero rounded cents gives `Free` without a debit.
- A definitive `Declined` ends collection. After a timeout or uncertain crash, only `Billing.lookup({ session })` can settle the debit. `Missing` or a lookup timeout leaves `Uncertain`. Recheck requests another lookup. A matching `Found` invoice gives `Paid`. A mismatched success on either route ends in `Disputed` for manual review. Both waiting phases can last indefinitely. Recheck has no effect elsewhere.
- [The owner policy](intent.policy) asks for at most one debit command per instance, a closed meter before billing, no debit on free sessions and payment evidence before reporting success. It also asks whether a missing payment can later be found. The public predicates cannot compare meter values, express the tariff calculation, check receipt contents or establish a hardware cutoff. The provider must associate each key with the correct payer and report actual settlement.
- The quickstart explains timer preservation with `stay`. The less obvious part was finding how to exercise a machine with external calls. The runtime guide describes manual pumping separately from the task service walkthrough.

Run the [independent scenarios](../README.md#reproduce) from the repository root.

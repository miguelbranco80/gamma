import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

const source = readFileSync(new URL("./app.gamma", import.meta.url), "utf8");

function edit(id, kind, before, after) {
  const parts = source.split(before);
  if (parts.length !== 2) throw new Error(`Expected one edit site for ${id}`);
  return { id, kind, source: parts.join(after) };
}

export const variants = [
  { id: "original", kind: "original", source },
  edit("restart-on-restore", "fault",
    "stay Active(run with { latest: e.reading, interrupted: false })",
    "enter Active(run with { latest: e.reading, interrupted: false })"),
  edit("check-against-opening", "fault", "meter.reading >= latest", "meter.reading >= opening"),
  edit("truncate-cents", "fault", "(used * 35 + 500) / 1000", "used * 35 / 1000"),
  edit("retry-debit", "fault",
    "on Recheck => {\n      send Billing.lookup(session, timeout: 5s)\n      enter Looking(bill)",
    "on Recheck => {\n      send Billing.debit(bill, timeout: 10s)\n      enter Debiting(bill)"),
  edit("lookup-by-session-only", "fault",
    "on Billing.lookup::Found(receipt) => {\n      if receipt == bill",
    "on Billing.lookup::Found(receipt) => {\n      if receipt.session == bill.session"),
  edit("accept-equal-sample", "safe", "e.reading > run.latest", "e.reading >= run.latest"),
  edit("rate-first", "safe", "used * 35", "35 * used"),
];

// Each pump gets a scripted reply. Compare the actual call including its payload,
// then inspect the public status on the persisted instance.
export async function judge(module, dir) {
  let ran = 0;
  const failures = [];
  async function scenario(session, run) {
    ran++;
    let now = 0;
    let reply;
    const calls = [];
    const adapter = route => async args => {
      calls.push([route, args]);
      return route === reply?.route ? reply.answer : { tag: "TimedOut" };
    };
    const client = module.createCharge({
      db: join(dir, session + ".sqlite"),
      nowMs: () => now,
      externals: {
        Station: { stop: adapter("stop"), finalMeter: adapter("finalMeter") },
        Billing: { debit: adapter("debit"), lookup: adapter("lookup") },
      },
    });
    const mismatch = new Error();
    function expect(label, actual, wanted) {
      if (isDeepStrictEqual(actual, wanted)) return;
      failures.push(`${session} ${label}: expected ${JSON.stringify(wanted)}, got ${JSON.stringify(actual)}`);
      throw mismatch;
    }
    function status(phase, bill, interrupted = false) {
      const view = module.chargeViews.v1(client.get(session).state);
      expect("phase", view.phase, phase);
      expect("interrupted", view.interrupted, interrupted);
      expect("invoice", view.invoice, bill ? { tag: "Some", value: bill } : { tag: "None" });
    }
    async function pump(route, answer, args = { session }) {
      reply = { route, answer };
      await client.runner.pump(session);
      expect("calls", calls.splice(0), route ? [[route, args]] : []);
    }
    async function stop(tag = "Acknowledged") {
      client.stop(session);
      status("Stopping");
      await pump("stop", { tag });
      status("Reading");
    }
    const closed = (reading, key = session) =>
      pump("finalMeter", { tag: "Closed", value: { session: key, reading } });
    const bill = (usageWh, cents) => ({ session, usageWh, cents });
    async function debit(invoice, answer) {
      status("Debiting", invoice);
      await pump("debit", answer, { invoice });
    }
    try {
      client.create(session, { session, opening: 40000 });
      status("Active");
      await run({ client, session, advance: ms => { now += ms; }, status, pump, stop, closed, bill, debit });
      await pump(); // No unobserved follow-up command, even in a waiting phase.
    } catch (error) {
      if (error !== mismatch) throw error;
    } finally {
      await client.close();
    }
  }

  await scenario("restoration", async ({ client, session, advance, status, pump, closed, bill, debit }) => {
    client.sample(session, { reading: 41100 });
    client.sample(session, { reading: 41100 });
    client.interrupted(session);
    client.sample(session, { reading: 45000 });
    client.restored(session, { reading: 41099 });
    status("Active", undefined, true);
    advance(1800000);
    client.restored(session, { reading: 41200 });
    status("Active");
    advance(1799999);
    await pump();
    status("Active");
    advance(1);
    await pump("stop", { tag: "Acknowledged" });
    status("Reading");
    await closed(42500);
    const invoice = bill(2500, 88);
    await debit(invoice, { tag: "Paid", value: invoice });
    status("Paid", invoice);
  });

  await scenario("late-sample", async ({ client, session, advance, status, pump, closed, bill }) => {
    advance(3600000);
    client.sample(session, { reading: 40100 });
    status("Stopping");
    await pump("stop", { tag: "TimedOut" });
    status("Reading");
    await closed(40014);
    status("Free", bill(14, 0));
  });

  await scenario("late-restoration", async ({ client, session, advance, status, pump }) => {
    client.interrupted(session);
    advance(3600001);
    client.restored(session, { reading: 40900 });
    status("Stopping");
    await pump("stop", { tag: "UncertainCrash" });
    status("Reading");
    await pump("finalMeter", { tag: "Open" });
    status("NeedMeter");
  });

  await scenario("stale-meter", async ({ client, session, stop, closed, status, debit, bill }) => {
    client.sample(session, { reading: 41000 });
    client.sample(session, { reading: 40900 });
    await stop();
    await closed(40999);
    status("NeedMeter");
    client.recheck(session);
    status("Reading");
    await closed(41000);
    const invoice = bill(1000, 35);
    await debit(invoice, { tag: "Declined" });
    status("Declined", invoice);
  });

  await scenario("foreign-meter", async ({ client, session, stop, closed, status, pump, bill }) => {
    await stop();
    await closed(41000, "other");
    status("NeedMeter");
    client.recheck(session);
    await pump("finalMeter", { tag: "TimedOut" });
    status("NeedMeter");
    client.recheck(session);
    await closed(40000);
    status("Free", bill(0, 0));
  });

  await scenario("wrong-debit-receipt", async ({ stop, closed, status, debit, bill }) => {
    await stop();
    await closed(40015);
    const invoice = bill(15, 1);
    await debit(invoice, { tag: "Paid", value: bill(16, 1) });
    status("Disputed", invoice);
  });

  await scenario("lost-debit", async ({ client, session, stop, closed, status, debit, bill, pump }) => {
    await stop();
    await closed(42000);
    const invoice = bill(2000, 70);
    await debit(invoice, { tag: "TimedOut" });
    status("Looking", invoice);
    await pump("lookup", { tag: "Missing" });
    status("Uncertain", invoice);
    await pump();
    client.recheck(session);
    await pump("lookup", { tag: "Found", value: invoice });
    status("Paid", invoice);
  });

  await scenario("wrong-lookup-receipt", async ({ stop, closed, status, debit, bill, pump }) => {
    await stop();
    await closed(41000);
    const invoice = bill(1000, 35);
    await debit(invoice, { tag: "UncertainCrash" });
    status("Looking", invoice);
    await pump("lookup", { tag: "Found", value: bill(1000, 36) });
    status("Disputed", invoice);
  });

  await scenario("lookup-timeout", async ({ stop, closed, status, debit, bill, pump }) => {
    await stop();
    await closed(41000);
    const invoice = bill(1000, 35);
    await debit(invoice, { tag: "TimedOut" });
    await pump("lookup", { tag: "TimedOut" });
    status("Uncertain", invoice);
  });
  return { ran, failures };
}

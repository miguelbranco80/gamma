import assert from "node:assert/strict";
import { test } from "node:test";
import { openPayout } from "./generated/payout-v2.ts";
import { writerProgram } from "./generated/writer.ts";
import { Recipients } from "./providers.ts";

for (const target of ["post", "write"]) {
  test("a missing " + target + " blocks progress until the original arrives", async () => {
    const bank = new Recipients(":memory:");
    const service = openPayout({ db: ":memory:", writer: writerProgram, externals: bank.externals, verify: bank.verify });
    const submit = (scope: string, payee: string) => {
      bank.expect(JSON.stringify([scope, "same"]), payee, 10001);
      return service.for(scope).submit("same", { payee, gross: 10001, currency: "CHF" });
    };
    let release!: () => Promise<unknown>;
    let issued = 0;
    try {
      if (target === "post") {
        const send = bank.externals.Bank.post;
        bank.externals.Bank.post = async (args, ctx) => {
          issued++;
          release = () => send(args, ctx);
          return { tag: "TimedOut" };
        };
      } else {
        const send = bank.externals.Storage.write;
        bank.externals.Storage.write = async (args, ctx) => {
          if (++issued > 1) return send(args, ctx);
          release = () => send(args, ctx);
          return { tag: "TimedOut" };
        };
      }
      const a = submit("A", "Ann");
      await service.step();
      await service.step();
      let b;
      if (target === "write") {
        assert.ok(service.flush());
        await service.step();
        b = submit("B", "Bob");
      }
      for (let i = 0; i < 100; i++) {
        await service.step();
        assert.equal(service.flush(), false);
      }
      assert.equal(issued, 1);
      assert.equal(a.cancel(), false);
      if (b) {
        assert.equal(bank.calls("post").length, 2);
        assert.equal(bank.calls("watch").length, 100);
        assert.ok(bank.calls("watch").every(row =>
          (row as { item: { payment: { payee: string } } }).item.payment.payee === "Ann"));
        assert.equal(a.status("v2").status, "Posted");
        assert.equal(b.status("v2").status, "Posted");
      } else {
        assert.equal(bank.calls("lookup").length, 100);
        assert.equal(bank.calls("post").length, 0);
        assert.equal(a.status("v2").status, "Pending");
      }
      await release();
      for (let i = 0; i < 5; i++) { service.flush(); await service.step(); }
      assert.equal(a.status("v2").status, "Paid");
      if (b) assert.equal(b.status("v2").status, "Paid");
      assert.equal(bank.calls("post").length, b ? 2 : 1);
    } finally { await service.close(); bank.close(); }
  });
}

for (const byBatch of [false, true]) {
  test("two stores with the same first batch " + (byBatch ? "lose work under batch deduplication" : "finish by operation"), async () => {
    const bank = new Recipients(":memory:");
    const open = () => openPayout({ db: ":memory:", writer: writerProgram, externals: bank.externals, verify: bank.verify });
    const write = bank.externals.Storage.write;
    const batches: string[] = [];
    bank.externals.Storage.write = async (args, ctx) => {
      const repeated = batches.includes(args.batch);
      batches.push(args.batch);
      if (byBatch && repeated) return { tag: "Submitted" };
      return write(args, ctx);
    };
    const first = open(), second = open();
    try {
      const start = (owner: typeof first, scope: string) => {
        bank.expect(JSON.stringify([scope, "1"]), "Ann", 10001);
        return owner.for(scope).submit("1", { payee: "Ann", gross: 10001, currency: "CHF" });
      };
      const a = start(first, "A"), b = start(second, "B");
      for (const owner of [first, second]) {
        await owner.step();
        await owner.step();
        assert.ok(owner.flush());
      }
      await first.step();
      await second.step();
      assert.equal(batches.length, 2);
      assert.equal(batches[0], batches[1]);
      await first.step();
      for (let i = 0; i < 100; i++) await second.step();
      assert.equal(a.status("v2").status, "Paid");
      assert.equal(b.status("v2").status, byBatch ? "Posted" : "Paid");
      assert.equal(bank.calls("post").length, 2);
      assert.equal(bank.calls("watch").length, byBatch ? 101 : 2);
      assert.equal(bank.db.prepare("SELECT COUNT(*) AS n FROM ledger").get()!.n, byBatch ? 1 : 2);
    } finally { await first.close(); await second.close(); bank.close(); }
  });
}

for (const independent of [false, true]) {
  test("a committed entry with a withheld answer " + (independent ? "isolates the delay" : "blocks the next caller"), async () => {
    const bank = new Recipients(":memory:");
    const watch = bank.externals.Storage.watch;
    let withhold = true, delayed = 0;
    bank.externals.Storage.watch = async (args, ctx) => {
      const answer = await watch(args, ctx);
      assert.equal(answer.tag, "Confirmed");
      if (withhold && args.item.payment.payee === "Ann") {
        delayed++;
        return { tag: "TimedOut" };
      }
      return answer;
    };
    const open = () => openPayout({ db: ":memory:", writer: writerProgram, externals: bank.externals, verify: bank.verify });
    const a = open(), b = independent ? open() : a;
    const stores = [...new Set([a, b])];
    try {
      const submit = async (store: typeof a, scope: string, payee: string) => {
        bank.expect(JSON.stringify([scope, "same"]), payee, 10001);
        const t = store.for(scope).submit("same", { payee, gross: 10001, currency: "CHF" });
        await store.step();
        await store.step();
        return t;
      };
      const first = await submit(a, "A", "Ann");
      const next = await submit(b, "B", "Bob");
      for (const store of stores) {
        assert.ok(store.flush());
        await store.step();
      }
      assert.equal(bank.db.prepare("SELECT COUNT(*) AS n FROM ledger").get()!.n, 2);
      for (let i = 0; i < 100; i++) for (const store of stores) await store.step();
      assert.equal(delayed, 100);
      assert.equal(first.status("v2").status, "Posted");
      assert.equal(next.status("v2").status, independent ? "Paid" : "Posted");
      withhold = false;
      for (let i = 0; i < 2; i++) for (const store of stores) await store.step();
      assert.equal(first.status("v2").status, "Paid");
      assert.equal(next.status("v2").status, "Paid");
      assert.equal(bank.calls("post").length, 2);
      assert.equal(bank.calls("write").length, stores.length);
    } finally {
      for (const store of stores) await store.close();
      bank.close();
    }
  });
}

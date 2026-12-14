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

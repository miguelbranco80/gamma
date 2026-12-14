import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { loadTable, native } from "./decisions.ts";
import { Service, type Order } from "./host.ts";
import { Providers } from "./providers.ts";

const [graph, dir] = process.argv.slice(2);
const order: Order = { id: "same", gross: 10001, payee: "Ann", currency: "CHF" };

for (const [engine, decide] of [["table", loadTable(graph).decide], ["native", native]] as const) {
  for (const scenario of ["host-first", "service-first", "outbox"] as const) {
    const path = (name: string) => join(dir, [engine, scenario, name, "sqlite"].join("."));
    const shop = () => new DatabaseSync(path("shop"));
    const service = () => new Service(path("service"), decide, 2);
    let host = shop();
    let s = service();
    const provider = new Providers(path("provider"));
    host.exec("CREATE TABLE orders(body TEXT, state TEXT); CREATE TABLE pending(body TEXT)");
    host.prepare("INSERT INTO orders VALUES(?, 'draft')").run(JSON.stringify(order));
    function interrupt() {
      s.close();
      host.close();
      host = shop();
      s = service();
    }
    function state() { return host.prepare("SELECT state FROM orders").get()!.state; }
    function post() {
      assert(s.worker(1, "Open"));
      const receipt = provider.post(s.command(1, "Pay"));
      assert(s.worker(1, "Ack", receipt));
    }
    switch (scenario) {
      case "host-first":
        host.exec("UPDATE orders SET state='submitted'");
        interrupt();
        assert.equal(state(), "submitted");
        assert.throws(() => s.resume(1, order.id), /no such ticket/);
        console.log(engine, "host says submitted, missing ticket");
        break;
      case "service-first":
        s.submit(1, order);
        post();
        interrupt();
        assert.equal(state(), "draft");
        assert.equal(provider.db.prepare("SELECT count(*) AS n FROM bank").get()!.n, 1);
        console.log(engine, "host says draft, bank posted");
        break;
      case "outbox": {
        host.exec(`
          BEGIN IMMEDIATE;
          UPDATE orders SET state='submitted';
          INSERT INTO pending SELECT body FROM orders;
          COMMIT;
        `);
        interrupt();
        const deliver = () => {
          const row = host.prepare("SELECT body FROM pending").get()!;
          return s.submit(1, JSON.parse(String(row.body)));
        };
        deliver();
        post();
        interrupt(); // Recipient committed, but the host never saw its reply.
        assert.equal(deliver().status(2).status, "Posted");
        host.exec("DELETE FROM pending");
        assert.equal(state(), "submitted");
        assert.equal(s.db.prepare("SELECT count(*) AS n FROM commands WHERE effect='Start'").get()!.n, 1);
        assert.equal(provider.db.prepare("SELECT count(*) AS n FROM calls").get()!.n, 1);
        console.log(engine, "outbox redelivery rejoined one task and one bank call");
      }
    }
    s.close();
    host.close();
    provider.close();
  }
}

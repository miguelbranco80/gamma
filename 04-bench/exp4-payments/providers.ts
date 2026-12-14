// Test recipients have their own durable database. Compute expected amounts
// independently of the generated fee, and keep *every* invocation observable.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { checkedSend } from "@gamma/runtime";
import type { Payment, Entry, Evidence, PayoutExternals } from "./generated/payout.ts";
import type { WriterExternals } from "./generated/writer.ts";

export function evidence(item: Entry): Evidence {
  const { operation } = item.payment;
  return { operation, posting: item.posting, entry: "entry/" + operation };
}

export class Recipients {
  readonly db: DatabaseSync;
  readonly externals: PayoutExternals & WriterExternals;
  // The transport can corrupt an answer independently of the authoritative table.
  deliver: (receipt: Evidence) => Evidence = r => r;
  deliverPermit: (permit: string) => string = p => p;
  deliverPosting: (posting: string, via: "post" | "lookup") => string = p => p;
  afterPost: (order: Payment) => void = () => {};
  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS requests (seq INTEGER PRIMARY KEY, kind TEXT, body TEXT);
      CREATE TABLE IF NOT EXISTS orders (operation TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS bank (operation TEXT PRIMARY KEY, body TEXT NOT NULL, posting TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS ledger (operation TEXT PRIMARY KEY, body TEXT NOT NULL, evidence TEXT NOT NULL);
    `);
    const transport: PayoutExternals & WriterExternals = {
      Approvals: {
        check: async ({ order }) => {
          this.log("approve", order);
          this.checkOrder(order);
          return { tag: "Granted", value: this.deliverPermit("permit/" + order.operation) };
        },
      },
      Bank: {
        post: async ({ order, permit }) => {
          this.log("post", { order, permit });
          this.checkOrder(order);
          assert.equal(permit, "permit/" + order.operation);
          const posting = "bank/" + order.operation;
          this.db.prepare("INSERT OR IGNORE INTO bank VALUES (?, ?, ?)").run(order.operation, JSON.stringify(order), posting);
          this.afterPost(order);
          return { tag: "Posted", value: this.deliverPosting(posting, "post") };
        },
        lookup: async ({ order }) => {
          this.log("lookup", order);
          this.checkOrder(order);
          const row = this.db.prepare("SELECT * FROM bank WHERE operation = ?").get(order.operation);
          if (!row) return { tag: "NotFound" };
          assert.deepEqual(JSON.parse(String(row.body)), order);
          return { tag: "Found", value: this.deliverPosting(String(row.posting), "lookup") };
        },
      },
      Storage: {
        write: async ({ batch, head, tail }) => {
          this.log("write", { batch, head, tail });
          // Storage durably accepts an ordered batch. Visibility of each
          // prefix can advance independently of acknowledgment delivery.
          for (const item of [head, ...(tail.tag === "Some" ? [tail.value] : [])]) {
            const row = this.db.prepare("SELECT * FROM bank WHERE operation = ?").get(item.payment.operation);
            assert.ok(row);
            assert.deepEqual(JSON.parse(String(row.body)), item.payment);
            assert.equal(row.posting, item.posting);
            this.db.prepare("INSERT OR IGNORE INTO ledger VALUES (?, ?, ?)")
              .run(item.payment.operation, JSON.stringify(item), JSON.stringify(evidence(item)));
          }
          return { tag: "Submitted" };
        },
        watch: async ({ batch, item }) => {
          this.log("watch", { batch, item });
          const row = this.db.prepare("SELECT * FROM ledger WHERE operation = ?").get(item.payment.operation);
          if (!row) return { tag: "TimedOut" };
          assert.deepEqual(JSON.parse(String(row.body)), item);
          return { tag: "Confirmed", value: this.deliver(JSON.parse(String(row.evidence))) };
        },
      },
    };

    const authorize = ({ order }: { order: Payment }, { instanceId }: { instanceId: string }) =>
      order.operation === instanceId && this.authorized(order);
    this.externals = {
      Approvals: {
        check: checkedSend(transport.Approvals.check, {
          authorize,
          verify: ({ order }, reply) => reply.tag !== "Granted" ||
            (this.authorized(order) && reply.value === "permit/" + order.operation),
        }),
      },
      Bank: {
        post: checkedSend(transport.Bank.post, {
          authorize: (args, attempt) => authorize(args, attempt) && args.permit === "permit/" + args.order.operation,
          verify: ({ order }, reply) => reply.tag !== "Posted" || this.posted(order, reply.value),
        }),
        lookup: checkedSend(transport.Bank.lookup, {
          authorize,
          verify: ({ order }, reply) => reply.tag !== "Found" || this.posted(order, reply.value),
        }),
      },
      Storage: transport.Storage,
    };
  }

  expect(operation: string, payee: string, gross: number, currency = "CHF") {
    const fee = Math.floor(gross / 100);
    const order: Payment = { operation, payee, currency, gross, fee, net: gross - fee };
    this.db.prepare("INSERT OR IGNORE INTO orders VALUES (?, ?)").run(operation, JSON.stringify(order));
    this.checkOrder(order);
  }

  private checkOrder(order: Payment) {
    assert.ok(this.authorized(order), "missing or different independent order");
  }

  private authorized(order: Payment) {
    const row = this.db.prepare("SELECT body FROM orders WHERE operation = ?").get(order.operation);
    return !!row && isDeepStrictEqual(order, JSON.parse(String(row.body)));
  }

  private posted(order: Payment, posting: string) {
    const row = this.db.prepare("SELECT * FROM bank WHERE operation = ?").get(order.operation);
    return !!row && row.posting === posting && isDeepStrictEqual(order, JSON.parse(String(row.body)));
  }

  verify = (item: Entry, receipt: Evidence): boolean => {
    const row = this.db.prepare("SELECT * FROM ledger WHERE operation = ?").get(item.payment.operation);
    return !!row && isDeepStrictEqual(JSON.parse(String(row.body)), item)
      && isDeepStrictEqual(JSON.parse(String(row.evidence)), receipt);
  };

  private log(kind: string, payload: unknown) {
    this.db.prepare("INSERT INTO requests(kind,body) VALUES (?,?)").run(kind, JSON.stringify(payload));
  }

  calls(kind: string): unknown[] {
    return this.db.prepare("SELECT body FROM requests WHERE kind = ? ORDER BY seq").all(kind)
      .map(row => JSON.parse(String(row.body)) as unknown);
  }

  close() { this.db.close(); }
}

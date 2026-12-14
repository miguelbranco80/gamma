// One job per process. A trusted test connection supplies the operation
// independently of the ID in the application's request.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mock } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { writer } from "./recipient.mjs";

const [binding, operation, job, fault, cut, input, mode] = process.argv.slice(2);
const { createPayout, createProposal } = await import(binding);
const recipient = new DatabaseSync("recipient.sqlite");
const post = mode === "keyed" ? writer(recipient) : null;
const log = (method, body) => recipient.prepare("INSERT INTO calls VALUES (?, ?, ?)").run(operation, method, JSON.stringify(body));
function crash(at) {
  if (cut === at) process.kill(process.pid, "SIGKILL");
}

function commit(request) {
  log("write", request);
  crash("before");
  const body = { ...request };
  if (fault === "rewrite") body.id = "other";
  if (fault === "swap") body.id = body.id === "case-1" ? "case-2" : "case-1";
  if (fault === "fee") body.cents += 1;
  if (fault === "text") body.text = "after:other";
  if (fault === "fiction") return "receipt-missing";
  if (post) {
    const receipt = post(operation, body);
    assert.ok(receipt, "Recipient refused the write");
    crash("after");
    return receipt;
  }
  const added = recipient.prepare("INSERT INTO entries VALUES (?, ?)").run(operation, JSON.stringify(body));
  crash("after");
  return "receipt-" + (fault === "sibling" ? 1 : added.lastInsertRowid);
}

function lookup(body) {
  log("lookup", body);
  const row = recipient.prepare("SELECT rowid AS seq, body FROM entries WHERE operation=? ORDER BY rowid").all(operation)
    .find(r => {
      const saved = JSON.parse(r.body);
      return saved.id === body.id && (body.text === undefined || saved.text === body.text);
    });
  return row ? "receipt-" + row.seq : null;
}

const Bank = {
  async pay(body) { return { tag: "Posted", value: commit(body) }; },
  async lookup(body) {
    const value = lookup(body);
    return value ? { tag: "Found", value } : { tag: "Missing" };
  },
};
const Tools = {
  async begin() { return { tag: "Saved" }; },
  async review() { return { tag: "Checked", value: { first: "ONE", second: "TWO" } }; },
  async finish(body) { commit(body); return { tag: "Saved" }; },
  async receipt(body) { return { tag: lookup(body) ? "Found" : "Missing" }; },
};

const args = JSON.parse(input);
const errors = [];
mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
const client = (createPayout ?? createProposal)({
  db: "machine.sqlite", externals: { Bank, Tools }, onPumpError: e => errors.push(e),
});
try {
  if (!client.get(job)) client.create(job, fault === "admit" ? { ...args, id: "other" } : args);
  client.start();
  await turn();
  if (createProposal && client.get(job).state.tag === "Waiting") {
    client.approve(job);
    await turn();
    mock.timers.tick(30);
    await turn();
  }
  assert.deepEqual(errors, []);
  const { state } = client.get(job);
  // Only this boundary knows the programs' terminal representations.
  const result = { operation, status: "confirmed" };
  if (state.tag === "Paid") result.receipt = state.value;
  else if (state.tag === "NeedsReview") result.status = "review";
  else assert.equal(state.tag, "Done");
  console.log(JSON.stringify(result));
} finally {
  await client.close();
  mock.timers.reset();
  recipient.close();
}

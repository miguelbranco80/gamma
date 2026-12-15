// Three executions with real pending claims. In the two interrupted runs
// the original sender has gone away before the replacement worker starts.
// Never supply a positive lookup without reading the recipient's durable row.
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { requireThat, same } from "./load.mjs";
import { compare } from "./observe.mjs";
import { open } from "./outcome-client.mjs";

function recipientFixture(recipient, example, id, unique) {
  recipient.exec("CREATE TABLE entries (operation TEXT NOT NULL" +
    (unique ? " UNIQUE" : "") + ", body TEXT NOT NULL, receipt TEXT NOT NULL) STRICT");
  const rows = () => recipient.prepare("SELECT * FROM entries ORDER BY rowid").all()
    .map(r => ({ operation: r.operation, body: JSON.parse(r.body), receipt: r.receipt }));
  const calls = [];
  function issue(claim) {
    const plan = claim.readonly ? example.lookup : example.write;
    calls.push({ op: claim.kind, body: claim.payload });
    compare(claim.kind === plan.op && same(claim.payload, plan.request), "Unexpected witness command",
      calls, plan.request, claim.payload);
  }
  function commit(claim) {
    recipient.prepare("INSERT INTO entries VALUES (?, ?, ?)" + (unique ? " ON CONFLICT(operation) DO NOTHING" : ""))
      .run(id, JSON.stringify(claim.payload), example.receipt);
  }
  function send(claim) {
    issue(claim);
    if (!claim.readonly) {
      commit(claim);
      return example.write.ok;
    }
    const saved = rows();
    if (saved.length === 0 && example.lookup.missing) return example.lookup.missing;
    requireThat(saved.length === 1 && saved[0].operation === id && saved[0].receipt === example.receipt &&
      same(saved[0].body, example.write.request), "Recovery lookup needs one matching committed row");
    return example.lookup.found;
  }
  return { rows, calls, issue, commit, send };
}

export async function witness(c, rule, dir, path, event) {
  mkdirSync(dir);
  const file = join(dir, "worker.sqlite");
  const { example, id, project, machine } = c;
  const clock = { now: 0 };
  const recipient = new DatabaseSync(join(dir, "recipient.sqlite"));
  const lost = path !== "direct", late = path === "resume";
  let scope;
  try {
    const { rows, calls, issue, commit, send } = recipientFixture(recipient, example, id, rule.recipient === "idempotent");
    const start = boot => open(c, file, boot, clock, send);
    function checkpoint(label) {
      scope.close();
      scope = undefined;
      copyFileSync(file, join(dir, "worker-" + label + ".sqlite"));
      recipient.prepare("VACUUM INTO ?").run(join(dir, "recipient-" + label + ".sqlite"));
    }
    function waiting(n) {
      const state = scope.state();
      requireThat(!rows().length && !machine.terminalTags.has(state.tag) &&
        example.unresolved.some(value => same(value, project(state))) && calls.length === n &&
        calls.slice(1).every(call => call.op === example.lookup.op),
        "Expected a negative lookup and a waiting client before " + event);
    }
    scope = start("original");
    scope.setup();
    let command;
    if (lost) {
      command = scope.claim();
      requireThat(command && !command.readonly, "Missing initial write on recovery path");
      issue(command);
      if (!late) commit(command);
      checkpoint("at-restart");
      scope = start("restarted");
    }
    const pump = () => scope.runner.pumpUntilQuiescent(id, 65);
    const work = await pump();
    requireThat(work.abandonedRecovered === Number(lost), "Recovery did not reclaim the expected write");
    if (late) {
      waiting(2);
      scope.input(event);
      await pump();
      waiting(3);
      // Stop while waiting. Deliver the original request with the worker
      // offline. The operator can still ask again after reopening.
      checkpoint("waiting");
      commit(command);
      scope = start("resumed");
      scope.input(event);
      await pump();
      requireThat(calls.length === 4 && calls.at(-1).op === example.lookup.op, "Missing final lookup on " + event);
    }
    const state = scope.state();
    const value = project(state);
    const { args, values } = example;
    const order = values === undefined ? { operation: id, args } : { operation: id, args, values };
    const evidence = { orders: [order], statement: { complete: true, entries: rows() },
      results: [{ operation: id, value }] };
    const verdict = rule.audit(evidence);
    requireThat(machine.terminalTags.has(state.tag) && same(value, example.confirmed) && verdict.status === "matched",
      "No confirmed " + path + " witness for " + id + ". Observed " + JSON.stringify(value));
    return { calls, evidence, verdict };
  } finally {
    scope?.close();
    recipient.close();
  }
}

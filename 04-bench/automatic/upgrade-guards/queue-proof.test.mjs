import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { guardEvidence } from "../../../compiler/bin/model/guard-evidence.mjs";
import { guardProvenance } from "../../../compiler/bin/model/guard-provenance.mjs";
import { compile, hash, read } from "../../../compiler/bin/model/load.mjs";
import { createRunner, SqliteGammaStore } from "../../../runtime/src/index.ts";
import { stripped } from "../bare.mjs";

const root = resolve(import.meta.dirname, "../../.."), gamma = join(root, "compiler/bin/gamma");
const publish = "04-bench/exp5-publish", payments = "04-bench/exp4-payments";
async function proof(t, folder, change = s => s) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-guard-assignment-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const name = folder === publish ? "indexer" : "writer";
  const source = key => stripped(folder + "/" + key + ".gamma");
  const old = key => join(dir, key + ".gamma");
  writeFileSync(old("protocol"), source("protocol"));
  writeFileSync(old(name), change(source(name)));
  const files = [old(name), join(root, folder, name + ".gamma")];
  const raw = await guardEvidence(gamma, files);
  assert.equal(raw.status, "loss", JSON.stringify(raw));
  const result = guardProvenance(gamma, files, raw, dir);
  assert.equal(result.status, "analyzed", result.error);
  return { checks: result.checks, files, dir, old, source };
}

test("check every assignment, retry and shift before excluding rejection of earlier sends", async t => {
  for (const folder of [payments, publish]) {
    const { checks, dir } = await proof(t, folder);
    assert.equal(checks.length, folder === publish ? 4 : 2);
    for (const c of checks) {
      assert.equal(c.status, c.reply ? "open" : "preserved", c.reason);
      assert.deepEqual(c.answers, {
        initial: "sat", invariant: "unsat", previous: "sat", lost: c.reply ? "sat" : "unsat",
      });
      assert.equal(c.assigned.advances, 2);
      const file = join(dir, "guard-provenance", c.file);
      assert.equal(hash(read(file)), c.digest);
      const result = execFileSync("z3", [file], { encoding: "utf8" });
      assert.deepEqual(result.trim().split(/\s+/), Object.values(c.answers));
    }
  }
});

test("a changed field on any route defeats preservation, including only on the second caller", async t => {
  for (const [folder, from, to, target] of [
    [publish, "s.head.base == revision", "s.head.base != revision", "Repository.apply"],
    [publish, "send Repository.current(next,", "send Repository.current(s.head,", "Repository.current"],
    [payments, "send Storage.write(batch, head, tail,", "send Storage.write(batch, head, None,", "Storage.write"],
    [payments, "send Storage.watch(batch, next,", "send Storage.watch(batch, s.head,", "Storage.watch"],
  ]) {
    const { checks } = await proof(t, folder, s => s.replace(from, to));
    const row = checks.find(c => c.operation === target);
    assert.equal(row.status, "open");
    assert.equal(row.answers.invariant, "unsat");
    assert.equal(row.answers.lost, "sat");
  }
});

test("a stale copy, a retained command during advance or a forbidden old send cannot justify a proof", async t => {
  const stale = await proof(t, publish, s => s.replace("stay Reading(s)",
    'stay Reading { head: s.head with { blob: "changed" }, tail: s.tail }'));
  for (const c of stale.checks) {
    assert.equal(c.answers.invariant, "sat");
    assert.equal(c.status, "open");
  }
  const stay = await proof(t, payments, s => s.replace("enter Watching { head: next", "stay Watching { head: next"));
  for (const c of stay.checks) {
    assert.equal(c.status, "unverified");
    assert.match(c.reason, /local reply/);
  }
  const empty = await proof(t, publish, s => s +
    "\ncontract { enforce inverted on Repository.current(edit) from Catalog.publish(first) => edit != first }");
  assert.equal(empty.checks[0].answers.previous, "unsat");
  assert.equal(empty.checks[0].status, "open");
});

test("two actual queued callers distinguish advancing the request from reusing the old head", async t => {
  for (const stale of [false, true]) {
    const { files, old, source } = await proof(t, publish, s =>
      stale ? s.replace("send Repository.current(next,", "send Repository.current(s.head,") : s);
    writeFileSync(old("publish"), source("publish"));
    const [task, writer, candidate] = await Promise.all([old("publish"), ...files].map(async file => (await compile(gamma, file)).bindings));
    const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "shared", nowMs: () => 0 });
    try {
      const one = { operation: "a", channel: "docs", base: "r1", blob: "b1" };
      const two = { operation: "b", channel: "photos", base: "r2", blob: "b2" };
      const receipt = { change: one, previous: "r1", revision: "r3", accepted: true };
      const queue = store.linkWriter(task.publishMachine, writer.indexerMachine, (item, proof) => {
        assert.deepEqual(item, one);
        assert.deepEqual(proof, receipt);
        return true;
      });
      const submit = createRunner(task.publishMachine, store, {
        execSend: c => ({ tag: "Present", value: c.payload.blob }),
      });
      for (const edit of [one, two]) {
        submit.create(edit.operation, edit);
        await submit.pump(edit.operation);
      }
      const id = queue.flush();
      const script = [
        ["Repository.current", { edit: one }, { tag: "Head", value: "r1" }],
        ["Repository.apply", { edit: one, observed: "r1", accept: true }, { tag: "Stored" }],
        ["Repository.find", { edit: one }, { tag: "Known", value: receipt }],
      ];
      let i = 0;
      const app = createRunner(writer.indexerMachine, store, {
        execSend(c) {
          const [operation, request, answer] = script[i++];
          assert.equal(c.kind, operation);
          assert.deepEqual(c.payload, request);
          return answer;
        },
      });
      for (const _ of script) {
        store.upgrade(candidate.indexerMachine);
        await app.pump(id);
      }
      assert.equal(i, 3);
      assert.equal(submit.getState("a").state.tag, "Returned");
      assert.equal(submit.getState("b").state.tag, "Committing");
      const outstanding = store.db.prepare("SELECT payload_json FROM outbox WHERE status='Pending'").all();
      assert.deepEqual(outstanding.map(r => JSON.parse(r.payload_json)), [{ edit: stale ? one : two }]);
      if (stale) assert.throws(() => store.upgrade(candidate.indexerMachine), /read_queued/);
      else {
        store.upgrade(candidate.indexerMachine);
        // The theorem assumes intact queue rows. Deliberately break that premise.
        store.db.prepare("UPDATE local_calls SET subject_json=? WHERE caller='b'").run(JSON.stringify(one));
        assert.throws(() => store.upgrade(candidate.indexerMachine), /read_queued/);
      }
    } finally { store.close(); }
  }
});

import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { guardEvidence } from "../../../compiler/bin/model/guard-evidence.mjs";
import { guardHistories } from "../../../compiler/bin/model/guard-history.mjs";
import { compile } from "../../../compiler/bin/model/load.mjs";
import { upgrade } from "../../../compiler/bin/model/upgrade.mjs";
import { createAdapters } from "../../exp6-first-use/rooms/adapters.mjs";

const gamma = resolve(import.meta.dirname, "../../../compiler/bin/gamma");
const rooms = resolve(import.meta.dirname, "../../exp6-first-use/rooms/main.gamma");
const print = resolve(import.meta.dirname, "../../exp6-first-use/print/main.gamma");
const payout = resolve(import.meta.dirname, "../../exp2-payout/payout.gamma");
const read = file => readFileSync(file, "utf8");
const slot = "2030-12-16T07:00Z";
const restricted = read(rooms).replace("contract {", `contract {
  enforce available on Calendar.claim::Holder(sent, place, time, who, answer) =>
    place != "cedar" || time != "${slot}" || sent != answer`);

function file(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-guard-upgrade-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "source.gamma");
  writeFileSync(path, source);
  return path;
}

async function compare(files, phase) {
  const guards = await guardEvidence(gamma, files);
  assert.equal(guards.status, "loss", JSON.stringify(guards));
  const histories = await guardHistories(gamma, files, guards);
  assert.equal(histories.status, "changed", JSON.stringify(histories));
  assert.deepEqual(histories.witnesses.map(w => w.command.status), ["Pending", "Dispatched"]);
  for (const w of histories.witnesses) {
    assert.ok(w.replayed && w.before.accepted && !w.after.accepted);
    assert.equal(w.after.error, "ContractError");
    assert.equal(w.phase, phase);
    assert.equal(w.before.status, phase === "reply" ? "Settled" : w.command.status);
    assert.equal(w.after.status, phase === "reply" ? "Dispatched" : w.command.status);
    if (w.event) {
      assert.equal(w.event.attemptId, w.command.attemptId);
      assert.equal(w.event.claimGen, w.command.claimGen + Number(w.command.status === "Pending"));
    }
  }
  return histories.witnesses[0];
}

test("the same rare request can block both pending and dispatched startup on individual copies", async t => {
  const next = file(t, read(rooms).replace("place == room", 'place == room && place != "X-73125"'));
  const sample = await upgrade(gamma, [rooms, next]);
  assert.equal(sample.status, "sampled");
  assert.deepEqual(sample.proven, []);
  const hit = await compare([rooms, next], "reopen");
  assert.deepEqual(hit.command.payload, { room: "X-73125" });
  assert.equal(hit.command.timeoutMs, 5000);
  const budget = file(t, read(payout).replace("units == amount", "units == amount && units != 73125"));
  copyFileSync(join(dirname(payout), "approval.gamma"), join(dirname(budget), "approval.gamma"));
  const parallel = await compare([payout, budget], "reopen");
  assert.equal(parallel.operation, "Checks.run_budget");
  assert.equal(parallel.context.amount, 73125);
  assert.equal(parallel.command.payload.amount, parallel.context.amount);
});

test("unit, value and record reply losses use the exact saved request and old response identity", async t => {
  const denied = file(t, read(rooms).replace("contract {",
    'contract {\n  enforce late on Calendar.check::Known(place) => place != "X-73125"'));
  const unit = await compare([rooms, denied], "reply");
  assert.equal(unit.event.kind, "Calendar.check::Known");
  assert.ok(!Object.hasOwn(unit.event, "payload"));
  const next = file(t, restricted);
  assert.equal((await upgrade(gamma, [rooms, next])).status, "sampled");
  const hit = await compare([rooms, next], "reply");
  assert.equal(hit.command.payload.room, "cedar");
  assert.equal(hit.command.payload.slot, slot);
  assert.equal(hit.command.payload.key, hit.event.payload);
  assert.equal(hit.prefix[1].replies[0].tag, "Known");
  const printer = file(t, read(print).replace("contract {",
    'contract {\n  enforce retained on Spool.inspect::Found(sent, job) => job.key != sent || job.content != "old"'));
  const record = await compare([print, printer], "reply");
  assert.deepEqual(record.event.payload, { key: record.context.operation, content: "old" });
});

test("the separate public ticket API and supplied local Calendar actually commit before delivery fails", async t => {
  const next = file(t, restricted);
  const [a, b] = await Promise.all([rooms, next].map(f => compile(gamma, f)));
  const seed = join(dirname(next), "seed.sqlite");
  const reserve = { room: "cedar", slot, customer: "Ada" };
  async function run(build, db, body) {
    const calendar = createAdapters({ db });
    const api = build.bindings.openReserve({ db, externals: calendar.externals });
    try { await body(api, api.for("office"), calendar); }
    finally { await api.close(); calendar.close(); }
  }
  await run(a, seed, async (api, client, calendar) => {
    const ticket = client.submit("r1", reserve);
    await api.step();
    assert.equal(ticket.status("v1").status, "Reserving");
    assert.deepEqual(calendar.list(), []);
  });
  for (const [i, release] of [a, b].entries()) {
    const db = join(dirname(next), "copy-" + i + ".sqlite");
    copyFileSync(seed, db);
    copyFileSync(seed + ".calendar.sqlite", db + ".calendar.sqlite");
    await run(release, db, async (api, client, calendar) => {
      const ticket = client.resume("r1");
      if (i) await assert.rejects(api.step(), /Contract available failed on Calendar.claim::Holder/);
      else await api.step();
      assert.equal(ticket.status("v1").status, i ? "Reserving" : "Booked");
      assert.deepEqual(calendar.list().map(o => ({ ...o })), [reserve]);
    });
  }
});

test("adjacent schemas migrate first, then reject the same ordinary reply", async t => {
  const source = `module Fetch
version 1
external Feed { send readonly read(article: Int, timeout: Duration) -> Found(String) | TimedOut }
states v1 { Waiting terminal Done }
machine Fetch(article: Int) uses Feed {
  init() => { send Feed.read(article, timeout: 1s) enter Waiting }
  state Waiting {
    on Feed.read::Found(text) => enter Done
    on Feed.read::TimedOut => enter Done
  }
}
contract { enforce identity on Feed.read(n) => n == article }`;
  const revised = source.replace("version 1", "version 2").replace("machine Fetch", `states v2 { Waiting terminal Done }
migrate v1 -> v2 { Waiting => Waiting Done => Done }
machine Fetch`).replace("contract {", 'contract { enforce different on Feed.read::Found(n, text) => n != 73125\n');
  const result = await compare([file(t, source), file(t, revised)], "reply");
  assert.equal(result.before.version, 1);
  assert.equal(result.after.version, 2);
  assert.equal(result.command.payload.article, 73125);
});

test("a typed loss alone, stale build, or different stored memory never proves a release failure", async t => {
  const old = file(t, read(rooms).replace("place == room", "true"));
  const paths = [old, rooms];
  const evidence = await guardEvidence(gamma, paths);
  assert.equal(evidence.status, "loss");
  const impossible = await guardHistories(gamma, paths, evidence);
  assert.equal(impossible.status, "unverified");
  assert.deepEqual(impossible.witnesses, []);
  assert.match(impossible.gaps.join(), /No exact old request/);
  const stale = await guardHistories(gamma, [rooms, rooms], evidence);
  assert.match(stale.error, /Build changed/);
  assert.deepEqual(stale.witnesses, []);
  const real = [rooms, file(t, restricted)];
  const changed = structuredClone(await guardEvidence(gamma, real));
  const row = changed.checks.find(c => c.lost);
  row.lost.request.key = "another-key";
  row.lost.context.operation = "a-different-key";
  assert.deepEqual((await guardHistories(gamma, real, changed)).witnesses, []);
});

test("review reports a saved case after structural compatibility succeeds",async t=>{
  const { invoke } = await import("../bare.mjs");
  const path = file(t,restricted);
  const dir = dirname(path), out=join(dir,"review");
  const result = invoke(dir,gamma,["review",rooms,path,"--out",out]);
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stdout,/^CHANGED/);
  assert.match(result.stdout,/Dispatched Calendar\.claim .*rejects Calendar\.claim::Holder/);
  assert.doesNotMatch(result.stdout,/No live upgrade|No differing execution/);
  const {evidence:e}=JSON.parse(read(join(out,"report.json")));
  assert.equal(e.compatibility.status,"compatible");
  assert.equal(e.guardAdmission.status,"loss");
  assert.equal(e.guardHistories.witnesses.length,2);
  const row=e.guardAdmission.checks.find(c=>c.lost);
  assert.equal(row.reply,"Holder");
  const { execFileSync } = await import("node:child_process");
  const answers = execFileSync("z3",[join(out,"guards",row.file)],{encoding:"utf8"});
  assert.deepEqual(answers.trim().split(/\s+/),Object.values(row.answers));
});

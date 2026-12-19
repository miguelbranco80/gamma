import assert from "node:assert/strict";
import { test } from "node:test";
import { appendFileSync,readFileSync } from "node:fs";
import { join } from "node:path";
import { recheck } from "../../compiler/bin/core/archive.mjs";
import { standaloneChecks } from "../../compiler/bin/core/restart-standalone.mjs";
import { review } from "../../compiler/bin/core/review.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

const upgradeFrom = join(import.meta.dirname,"../exp10-cue-meter/original.gamma");
const before = readFileSync(upgradeFrom,"utf8");
const schema = before.match(/^states v1 \{[^]*?^\}/m)[0];
const migrate = `migrate v1 -> v2 {
  Opening => Opening
  Editing(s) => Editing(s)
  Measuring(s) => Measuring(s)
  Done(r) => Done(r)
  AtEnd => AtEnd
  BadAudio => BadAudio
  Offline => Offline
}`;
const next = before.replace("version 1","version 2").replace(schema,[schema,schema.replace("v1","v2"),migrate].join("\n\n"));
const required = ["upgrade/decisions","upgrade/frames","upgrade/continuation","upgrade/recovery","upgrade/deferred"];
const options = {upgradeFrom,temporal:true,fifo:2,monotone:true,required};

test("use the earlier cue meter schedule and bind both TLC runs to the archive",async t=>{
  const {file,dir} = fixture(t,next);
  const out = join(dir,"check");
  const r = await review(gamma,file,{...options,out});
  assert.equal(r.status,"met",JSON.stringify(r.failures));
  const {previous,restarts} = r.upgrade;
  const runs = previous.temporal.transactions.filter(g=>g.status === "replayed");
  assert.ok(runs.length);
  const queues = restarts.samples.filter(s=>s.cuts.some(c=>c.queued));
  assert.deepEqual(queues.map(s=>s.trace),runs.map(g=>"model/group-"+g.index));
  assert.ok(queues.some(s=>s.cuts.some(c=>c.queued === 2 && c.released === 2)));
  const short = await review(gamma,file,{upgradeFrom,required:["upgrade/deferred"]});
  assert.deepEqual(short.failures,[{id:"upgrade/deferred",reason:"Requires --temporal --fifo N"}]);
  const empty = standaloneChecks({...short.upgrade.restarts,fifo:2});
  assert.equal(empty.find(c=>c.id === "upgrade/deferred").status,"open");
  const repeat = ()=>recheck(gamma,file,{...options,recheck:out});
  const clean = await repeat();
  assert.equal(clean.recheck.status,"reproduced");
  assert.equal(clean.recheck.rounds,2);
  appendFileSync(join(out,"upgrade","previous","temporal",previous.temporal.results[0].output.file),"\n");
  const bad = await repeat();
  assert.equal(bad.recheck.status,"mismatch");
  assert.match(bad.failures[0].reason,/upgrade.*previous.*temporal/);
});

test("an earlier pair of queued edits exposes a changed alarm when the audio opens",async t=>{
  const {file} = fixture(t,next.replace("after 300ms","after 400ms"));
  const r = await review(gamma,file,{...options,required:["upgrade/deferred"]});
  assert.equal(r.status,"unverified");
  assert.deepEqual(r.failures.map(f=>f.id),["upgrade/deferred"]);
  assert.match(r.failures[0].reason,/Opening.*due_at_ms/);
  const rows = r.upgrade.restarts.samples.flatMap(s=>s.cuts);
  assert.ok(rows.some(c=>c.queued === 2 && c.released === 2 && c.status === "changed"));
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { appendFileSync,copyFileSync,readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { recheck } from "../../compiler/bin/core/archive.mjs";
import { review } from "../../compiler/bin/core/review.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

const app = join(import.meta.dirname,"../exp4-payments");
const caller = join(app,"payout-v2.gamma"), writer = join(app,"writer.gamma"), first = join(app,"payout.gamma");
const required = ["upgrade/schema","upgrade/frames","upgrade/decisions","upgrade/acceptance"];
const options = {peer:writer,upgradeFrom:first,required};

function changed(t,file,from,to) {
  const source = readFileSync(file,"utf8");
  assert.equal(source.split(from).length,2);
  const tmp = fixture(t,source.replace(from,to));
  copyFileSync(join(app,"protocol.gamma"),join(tmp.dir,"protocol.gamma"));
  return tmp.file;
}

test("the release gate records both builds and keeps typed acceptance separate",async t=>{
  const {dir} = fixture(t,"");
  const out = join(dir,"results");
  const args = ["verify",caller,"--core","--peer",writer,"--json","--upgrade-from",first,
    ...required.flatMap(n=>["--require",n])];
  const result = spawnSync(gamma,[...args,"--out",out],{encoding:"utf8",maxBuffer:4<<20});
  const r = JSON.parse(result.stdout);
  assert.equal(result.status,0,JSON.stringify(r.failures));
  assert.equal(r.status,"met");
  const {previous,versions,comparison,admission,checks} = r.upgrade;
  assert.deepEqual(versions,[1,2]);
  assert.equal(comparison.before.digest,previous.compiled);
  assert.equal(comparison.after.digest,r.subjects[0].compiled);
  assert.equal(admission.linked.program,r.subjects[1].compiled);
  assert.deepEqual(checks.filter(q=>q.status === "open").map(q=>q.id),["upgrade/wire"]);
  assert.equal((await recheck(gamma,caller,{...options,recheck:out})).status,"met");
  const stronger = await review(gamma,caller,{...options,required:[...required,"upgrade/wire"]});
  assert.deepEqual(stronger.failures.map(f=>f.id),["upgrade/wire"]);
  const file = join(out,"upgrade","peer","obligations.smt2");
  appendFileSync(file,"; changed\n");
  const edited = await recheck(gamma,caller,{...options,recheck:out});
  assert.equal(edited.status,"unverified");
  assert.match(edited.failures[0].reason,/upgrade.*peer.*obligations/);
});

test("compatible declarations and equal new launches cannot rescue a broken saved frame",async t=>{
  const edited = changed(t,caller,"posting: s.posting","posting: s.permit");
  const r = await review(gamma,edited,options);
  assert.equal(r.status,"unverified");
  assert.equal(r.upgrade.schema.status,"compatible");
  assert.equal(r.upgrade.comparison.status,"proved");
  assert.deepEqual(r.failures.map(f=>f.id),["upgrade/frames"]);
  assert.equal(r.upgrade.comparison.migration.status,"unverified");
});

test("earlier helpers, local answer checks and a schema mismatch fail separately",async t=>{
  const fee = changed(t,caller,"gross / 100","gross / 50");
  const r = await review(gamma,fee,options);
  assert.deepEqual(r.failures.map(f=>f.id),["upgrade/decisions","upgrade/acceptance"]);
  const unsafe = changed(t,writer," && item.posting == receipt.posting","");
  const q = await review(gamma,caller,{...options,peer:unsafe});
  assert.deepEqual(q.failures.map(f=>f.id),["upgrade/acceptance"]);
  assert.match(q.failures[0].reason,/Ledger.record\/Recorded/);
  const s = await review(gamma,caller,{...options,upgradeFrom:writer});
  assert.ok(s.completed,JSON.stringify(s.failures));
  assert.equal(s.upgrade.schema.status,"incompatible");
  assert.deepEqual(s.failures.map(f=>f.id),required);
  assert.ok(!s.upgrade.admission);
  const absent = await review(gamma,caller,{...options,upgradeFrom:undefined});
  assert.ok(absent.failures.every(f=>f.reason === "Requires --upgrade-from"));
});

test("the previous import closure is part of saved evidence",async t=>{
  const old = changed(t,first,"module Payout","module Payout // old");
  const out = join(old,"..","archive");
  const opts = {...options,upgradeFrom:old};
  const r = await review(gamma,caller,{...opts,out});
  assert.equal(r.status,"met",JSON.stringify(r.failures));
  const protocol = join(old,"..","protocol.gamma");
  writeFileSync(protocol,readFileSync(protocol,"utf8")+"\n// changed dependency\n");
  const checked = await recheck(gamma,caller,{...opts,recheck:out});
  assert.equal(checked.status,"unverified");
  assert.equal(checked.recheck.status,"mismatch");
});

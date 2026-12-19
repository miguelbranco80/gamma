import assert from "node:assert/strict";
import { copyFileSync,readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { recheck } from "../../compiler/bin/core/archive.mjs";
import { review } from "../../compiler/bin/core/review.mjs";
import { sampleChecks } from "../../compiler/bin/core/upgrade-live.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

const app = join(import.meta.dirname,"../exp4-payments"), other = join(import.meta.dirname,"../exp5-publish");
const file = join(app,"payout-v2.gamma"), writer = join(app,"writer.gamma"), first = join(app,"payout.gamma");
const required = ["upgrade/continuation","upgrade/partial"];
const options = {peer:writer,upgradeFrom:first,required};
const indexer = join(other,"indexer.gamma");
const publishing = {peer:join(other,"publish.gamma"),upgradeFrom:indexer,required};

function source(t,dir,program) {
  const temp = fixture(t,program);
  copyFileSync(join(dir,"protocol.gamma"),join(temp.dir,"protocol.gamma"));
  return temp.file;
}

function nextIndexer(t,drop) {
  const earlier = readFileSync(indexer,"utf8");
  const states = earlier.match(/states v1 \{[^]*?\n\}/)[0];
  const migrate = `migrate v1 -> v2 {
  Reading(s) => ${drop ? "Reading { head: s.head, tail: None }" : "Reading(s)"}
  Applying(s) => Applying(s)
  Looking(s) => Looking(s)
  Complete => Complete
}`;
  return source(t,other,earlier.replace("version 1","version 2")
    .replace(states,[states,states.replace("states v1","states v2"),migrate].join("\n\n")));
}

function inspected(r) {
  assert.ok(r.completed,JSON.stringify(r.failures));
  const {samples} = r.upgrade.restarts;
  assert.deepEqual(samples.map(s=>s.size),[1,2]);
  return samples[1].cuts;
}

test("a release replays the rest of the earlier execution from every committed cut",async t=>{
  const {dir} = fixture(t,"");
  const out = join(dir,"archive");
  const r = await review(gamma,file,{...options,out});
  assert.equal(r.status,"met",JSON.stringify(r.failures));
  const cuts = inspected(r);
  assert.equal(cuts.length,10);
  const [every,partial] = r.upgrade.checks.filter(q=>q.kind === "sample");
  assert.deepEqual([every.status,every.count,partial.status,partial.count],["matched",16,"matched",1]);
  assert.ok(cuts.every(c=>c.status === "matched" && c.reopened));
  const data = join(out,"upgrade","restarts.json");
  const bytes = readFileSync(data,"utf8");
  assert.equal(hash(bytes),r.upgrade.restarts.digest);
  const runs = JSON.parse(bytes);
  const {history,observations,rows} = runs[1];
  for (const c of rows) {
    assert.equal(c.control.length,1+c.suffix);
    assert.equal(c.candidate.length,c.control.length);
    for (const [i,key] of c.control.entries()) {
      const old = observations[key], next = observations[c.candidate[i]];
      assert.equal(hash(JSON.stringify(old)),key);
      assert.deepEqual(old.view,next.view);
    }
  }
  const start = rows.find(c=>c.published === 1 && c.assigned === 1);
  const before = observations[start.control[0]], after = observations[start.candidate[0]];
  const [a,b] = before.image.tickets;
  assert.equal(start.suffix,1);
  const prior = before.image.owners.find(o=>o.id === b.route[0]).state.value;
  const next = after.image.owners.find(o=>o.id === b.route[0]).state.value;
  assert.notEqual(prior.permit,prior.posting);
  assert.deepEqual(next,{authorization:prior.permit,posting:prior.posting});
  const final = observations[start.candidate.at(-1)].image;
  assert.deepEqual(final.tickets[0],a);
  assert.equal(final.tickets[1].answer.operation,b.route[0]);
  assert.equal(final.tickets[1].answer.posting,prior.posting);
  assert.equal(history.at(-1).action.claim.kind,"Storage.watch");
  final.tickets[1].answer.operation = a.route[0];
  writeFileSync(data,JSON.stringify(runs,null,2)+"\n");
  const bad = await recheck(gamma,file,{...options,recheck:out});
  assert.equal(bad.status,"unverified");
  assert.match(bad.failures[0].reason,/restarts\.json/);
});

test("a broken migration is visible through an earlier ticket before the second reply",async t=>{
  const wrong = source(t,app,readFileSync(file,"utf8").replace("posting: s.posting","posting: s.permit"));
  const r = await review(gamma,wrong,options);
  const cuts = inspected(r);
  assert.deepEqual(r.failures.map(f=>f.id),required);
  const changed = cuts.find(c=>c.published && c.assigned);
  assert.equal(changed.status,"changed");
  assert.equal(changed.error.stage,"open");
  assert.match(changed.error.reason,/view\.v2\.receipt/);
  assert.equal(cuts.at(-1).status,"matched");
});

test("the other endpoint can change and lose a second job only before the first answer",async t=>{
  const ordinary = await review(gamma,nextIndexer(t,false),publishing);
  assert.equal(ordinary.status,"met",JSON.stringify(ordinary.failures));
  assert.deepEqual(ordinary.upgrade.versions,[1,2]);
  const points = inspected(ordinary);
  assert.equal(points.length,11);
  assert.ok(points.some(c=>c.assigned === 1 && c.published === 1 && c.suffix === 3));
  const bad = await review(gamma,nextIndexer(t,true),publishing);
  const changed = inspected(bad);
  assert.deepEqual(bad.failures.map(f=>f.id),["upgrade/continuation"]);
  assert.equal(bad.upgrade.restarts.samples[0].status,"matched");
  assert.ok(changed.some(c=>c.assigned === 2 && c.status === "changed" && c.error.stage === "continue"));
  assert.ok(changed.filter(c=>c.published === 1).every(c=>c.status === "matched"));
});

test("no earlier answer or missing restart never supplies positive evidence",()=>{
  const once = {size:1,cuts:[{after:1,published:0,assigned:1,suffix:1,reopened:true,status:"matched"}]};
  const missing = {size:2,reason:"no accepted path",status:"open"};
  assert.deepEqual(sampleChecks({samples:[once,missing]}).map(q=>q.status),["open","open"]);
  assert.deepEqual(sampleChecks({samples:[once]}).map(q=>q.status),["open","open"]);
  const blocked = {size:2,cuts:[{after:1,published:1,assigned:1,suffix:1,status:"matched",reopened:false}]};
  assert.deepEqual(sampleChecks({samples:[once,blocked]}).map(q=>q.status),["open","open"]);
});

test("a changed Writer migration drops the second caller only while both tickets are assigned",async t=>{
  function upgradeWriter(tail) {
    const prior = readFileSync(writer,"utf8");
    const schema = prior.match(/^states v1 \{[^]*?^\}/m)[0];
    const migration = `migrate v1 -> v2 {
  Writing(s) => Writing(s)
  Watching(s) => Watching { head: s.head, tail: ${tail} }
  Complete => Complete
}`;
    const candidate = source(t,app,prior.replace("version 1","version 2")
      .replace(schema,[schema,schema.replace("v1","v2"),migration].join("\n")));
    return review(gamma,candidate,{peer:file,upgradeFrom:writer,
      required:["upgrade/frames","upgrade/commits","upgrade/decisions",...required]});
  }

  const kept = await upgradeWriter("match s.tail { Some(saved) => Some(saved) None => None }");
  assert.equal(kept.status,"met",JSON.stringify(kept.failures));
  assert.ok(inspected(kept).every(c=>c.status === "matched"));
  const frame = r=>r.upgrade.comparison.migration.obligations[0];
  assert.equal(frame(kept).status,"proved");
  const watching = r=>r.upgrade.commits.arms.find(a=>a.tag === "Watching");
  assert.equal(watching(kept).basis,"typed");
  const bad = await upgradeWriter("None");
  assert.deepEqual(bad.failures.map(f=>f.id),["upgrade/frames","upgrade/commits","upgrade/continuation"]);
  const {input,change,reachability} = frame(bad).example;
  assert.equal(watching(bad).symbolic.status,"possible");
  assert.equal(watching(bad).symbolic.coverage.length,6);
  assert.equal(bad.upgrade.commits.induction.expected.every(a=>a === "unsat"),true);
  assert.equal(reachability,"unknown");
  assert.equal(input.state.value.tail.tag,"Some");
  assert.ok(input.state.value.tail.value.payment.net>0);
  assert.deepEqual(change,{path:"value.tail.tag",before:"Some",after:"None"});
  const rows = inspected(bad);
  const lost = rows.find(c=>c.status === "changed");
  const found = watching(bad).execution;
  assert.equal(watching(bad).status,"refuted");
  assert.equal(found.size,2);
  assert.equal(found.after,lost.after);
  assert.equal(found.after,8);
  assert.deepEqual(found.change,{path:"value.tail.tag",before:"Some",after:"None"});
  assert.ok(found.control && found.candidate && found.control !== found.candidate);
  assert.equal(lost.assigned,2);
  assert.equal(lost.published,0);
  assert.match(lost.error.reason,/completion disagrees with remaining calls/);
  assert.ok(rows.some(c=>c.published === 1 && c.assigned === 1 && c.status === "matched"));
});

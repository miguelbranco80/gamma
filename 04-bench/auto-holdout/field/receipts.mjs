// Regression reader for the frozen holdout. No case information goes
// to review. Run after run.mjs prepare and run.mjs single.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join,resolve } from "node:path";

assert.equal(process.argv.length,3,"node receipts.mjs DIRECTORY");
const root = resolve(process.argv[2]);
const rows = JSON.parse(readFileSync(new URL("./first.json",import.meta.url)));
const changed = [];
let pairs = 0, replays = 0;
for (const { app,digest,id } of rows) {
  const dir = join(root,"single",digest);
  assert.equal(createHash("sha256").update(readFileSync(join(dir,"app.gamma"))).digest("hex"),digest);
  const { evidence } = JSON.parse(readFileSync(join(dir,"proof/report.json")));
  const r = evidence.receiptPaths;
  assert.equal(r.program.digest,evidence.currentExecutions.program.digest,id);
  replays += r.explored.replays;
  if (app === "subtitle" || id === "p05") {
    assert.equal(r.status,"unreached",id);
    if (id === "p05") assert.ok(r.gaps.includes("unmatched lookup arguments"));
    else assert.equal(r.explored.reads,0,id);
    continue;
  }
  assert.equal(r.status,"sampled",id);
  assert.equal(r.samples.length,1,id);
  const [s] = r.samples;
  assert.deepEqual(s.start.calls.at(-1),s.write,id);
  const { slot } = s.write.payload;
  for (const { direct,recovered } of [s,s.control].filter(Boolean)) {
    pairs++;
    const [immediate] = direct.history.inputs, [lost,found] = recovered.history.inputs;
    const { payload } = immediate.event;
    assert.deepEqual(payload.slot,slot,id);
    assert.deepEqual(found.event.payload,payload,id);
    assert.deepEqual(recovered.history.read.payload,{ slot },id);
    assert.deepEqual(direct.history.records,[{ method:"Locker.release",payload:{ slot } }],id);
    assert.deepEqual(recovered.history.records,direct.history.records,id);
    assert.deepEqual([immediate.atMs,lost.atMs,found.atMs],[s.write.atMs,s.write.atMs+4000,s.write.atMs+4000],id);
    assert.deepEqual(direct.ending.views.v1,{ label:"Opened",detail:payload.slip },id);
    assert.deepEqual(recovered.ending.views.v1,{ label:"Opened",detail:id==="p14" ? slot.lease : payload.slip },id);
  }
  if (s.difference) {
    changed.push(id);
    assert.deepEqual(s.difference.path,["views","v1","detail"]);
    assert.deepEqual(s.control.field.path,["slip"]);
    assert.equal(s.control.changed,"direct");
  }
}
assert.deepEqual(changed,["p14"]);
assert.equal(pairs,16);
assert.equal(replays,32);
console.log({ programs:rows.length,pairs,replays,changed });

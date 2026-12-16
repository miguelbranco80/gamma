// Check the solver's example against the owner rules for a radio
// break, independent of Gamma's evaluator or generated public view.
import assert from "node:assert/strict";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { cases, gamma } from "../auto-holdout/radio/prepare.mjs";
import { inductionPlan,sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { sourcePair } from "../../compiler/bin/model/source-pair.mjs";
import { invoke } from "./bare.mjs";

function desk({inputs},grace,multiplier) {
  const {station,window,daytime}=inputs[0].init;
  const room=window-5;
  let score=Infinity,track;
  for (const {event} of inputs.slice(1)) {
    assert.equal(event.kind,"Offer");
    const c=event.payload.cut;
    if (daytime && !c.clean || ![station,"*"].includes(c.licence)) continue;
    const gap=room-c.seconds;
    if (gap>grace || gap<0 && (!c.canFade || gap< -7)) continue;
    const cost=gap<0 ? -gap*multiplier : gap;
    if (cost<score) { score=cost; track=c.track; }
  }
  return track===undefined ? {prompt:"Offer a track",track:""} : {prompt:"Ready to cue",track};
}

function sources(t,...versions) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-panel-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const files=versions.map((s,i)=>{
    const f=join(dir,i+".gamma");
    writeFileSync(f,s);
    return f;
  });
  return {dir,files};
}
function search(files) {
  const [previousInduction,currentInduction]=files.map(file=>sourceFacts(gamma,file));
  for (const f of [previousInduction,currentInduction]) assert.equal(f.status,"proved",f.error);
  return sourcePair(gamma,files,{compatibility:{status:"compatible"},proof:{status:"unverified"},
    previousInduction,currentInduction});
}

for (const [id,name,allowance,weight] of [["weight","track",3,4],["short","prompt",4,2]]) {
  test("two producers see a different "+name+" without changing state",async t=>{
    const {dir,files}=sources(t,cases[0].source,cases.find(c=>c.test===id).source);
    const plain=inductionPlan(gamma,files[0]), rich=inductionPlan(gamma,files[0],plain.digest,{views:true});
    const routes=plan=>plan.handlers.flatMap(h=>h.routes);
    assert.ok(routes(plain).every(r=>!r.views));
    assert.ok(routes(rich).every(r=>r.views.shape["v1.track"]==="String"));
    assert.throws(()=>inductionPlan(gamma,files[1],plain.digest,{views:true}),/changed/);

    const result=invoke(dir,gamma,["review",...files,"--out","proof"]);
    const {status,evidence:e}=JSON.parse(readFileSync(join(dir,"proof/report.json")));
    assert.equal(status,"changed",result.stdout);
    const forward=e.sourceReplay;
    assert.equal(forward.status,"changed",forward.error);
    assert.equal(forward.views.status,"changed");
    assert.ok(forward.views.explored.completed>0);
    assert.match(result.stdout,/SQLite · views\.v1\./);
    for (const [n,r] of [forward,await search([...files].reverse())].entries()) {
      const {change:c}=r;
      assert.equal(r.status,"changed",r.error);
      assert.equal(c.path,"views.v1."+name);
      assert.equal(c.previousState,"Selecting");
      assert.equal(c.currentState,"Selecting");
      const expected=[desk(c,3,2)[name],desk(c,allowance,weight)[name]];
      if (n) expected.reverse();
      assert.deepEqual([c.before,c.after],expected);
      assert.notEqual(c.before,c.after);
      assert.equal(c.sharedInputs,c.inputs.length);
    }
  });
}

const show = `module Show
version 1
states v1 { terminal Ready(String) }
machine Show(name: String) {
  init() => enter Ready(name)
}
view v1 -> String {
  Ready(x) => if x == "required label" { "first" } else { "other" }
}`;

test("input labels must pass both versions again, and a hidden field is insufficient",async t=>{
  const r=await search(sources(t,show,show.replace('"first"','"second"')).files);
  assert.equal(r.status,"changed",r.error);
  assert.equal(r.change.inputs[0].init.name,"required label");
  assert.equal(r.change.namedInputs,undefined);
  const hide=show.replace('if x == "required label" { "first" } else { "other" }','"same"');
  const s=await search(sources(t,hide,hide.replace("enter Ready(name)",'enter Ready("private")')).files);
  assert.equal(s.status,"sampled",s.error);
  assert.equal(s.change,undefined);
  assert.equal(s.views.explored.satisfiable,0);
});

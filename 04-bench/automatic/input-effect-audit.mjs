// Rebuild each app independently, replay the public store inputs and
// read the single persisted envelope. No solver expressions on this path.
import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {isDeepStrictEqual} from "node:util";
import {join} from "node:path";
import {SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {checkedRules,eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {checkedInputEffects} from "../../compiler/bin/model/input-effect.mjs";
import {programs} from "../exp13-radio/edits.mjs";
import {applyEdit,edits} from "../exp14-split/edits.mjs";
import {gamma,rerunProof} from "./choice-cases.mjs";

const load=name=>readFileSync(new URL("../"+name+".gamma",import.meta.url),"utf8");
const workshop=load("exp14-split/workshop");
const cases=[{id:"workshop",source:workshop},...edits.map(e=>({id:e[0],source:applyEdit(workshop,e)})),
  ...programs(load("exp13-radio/original"))];
const total={programs:0,checks:0,changed:0,independent:0,histories:0,dispatches:0};

function compare(a,b,name="") {
  if (Object.is(a,b)) return [];
  if (!a || !b || typeof a!=="object" || typeof b!=="object") return [name];
  assert.deepEqual(Object.keys(a).sort(),Object.keys(b).sort());
  return Object.keys(a).flatMap(k=>compare(a[k],b[k],name?name+"."+k:k));
}

function send(machine,run) {
  let clock=run.inputs[0].atMs;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"audit",nowMs:()=>clock});
  const read=()=>JSON.parse(db.db.prepare("SELECT state_json FROM envelopes").get().state_json);
  try {
    db.createInstance(machine,"case",structuredClone(run.inputs[0].init));
    let prior;
    for (const {atMs,event} of run.inputs.slice(1)) {
      prior=read();
      clock=atMs;
      db.dispatchEvent(machine,"case",structuredClone(event));
      total.dispatches++;
    }
    assert.deepEqual(prior,run.prior);
    assert.deepEqual(run.context,run.inputs[0].init);
    const state=read();
    assert.deepEqual(state,run.state);
    total.histories++;
    return {state,data:{saved:prior.value,start:run.context,input:run.inputs.at(-1).event.payload}};
  } finally { db.close(); }
}

for (const {id,source} of cases) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-effects-"));
  try {
    const file=join(dir,"app.gamma");
    writeFileSync(file,source);
    const {digest}=inductionPlan(gamma,file);
    const report=await eventRules(gamma,file,digest,dir,{direct:true});
    const rows=checkedRules(JSON.parse(JSON.stringify(report)),digest,{direct:true}).filter(x=>x.inputEffects);
    assert.equal(rows.length,1,id+" "+(report.error??report.status));
    const [row]=rows, pairs=checkedInputEffects(row,digest);
    const radio=row.event==="Publish";
    assert.equal(pairs.length,radio?16:4,id);
    assert.equal(new Set(pairs.map(x=>x.field)).size,pairs.length);
    const expected=["unsat","sat",...pairs.flatMap(x=>["sat",x.changed?"sat":"unsat"])];
    rerunProof(row.inputEffects,dir,expected);
    total.checks+=expected.length;
    const original=await enforcedProgram(gamma,file);
    const {machine}=await enforcedProgram(gamma,file,original);
    const independent=[];
    for (const {before,after,field,changed} of pairs) {
      const a=send(machine,before),b=send(machine,after);
      assert.equal(compare(before.inputs,after.inputs).length,1);
      assert.deepEqual(compare(a.data,b.data),[field]);
      assert.equal(!isDeepStrictEqual(a.state,b.state),changed);
      if (changed) total.changed++;
      else { independent.push(field); total.independent++; }
    }
    const fixed=radio?["saved.opener.intro",id==="m11"?"saved.closer.intro":"saved.closer.outro"]:
      id==="ignore-kits"?["start.kits"]:[];
    assert.deepEqual(independent.sort(),fixed.sort(),id);
    console.log(id,pairs.length,"pairs · unchanged for",independent.join(", ")||"none");
    total.programs++;
  } finally {rmSync(dir,{recursive:true,force:true});}
}
console.log(JSON.stringify(total));

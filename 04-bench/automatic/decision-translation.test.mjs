// Inject one compiler defect in a disposable copy. First check that
// the defect stops every backend. Then, only in the copy, remove the
// translation check to demonstrate why replay and a proof can agree.
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {cpSync,existsSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {checkEffects} from "../../compiler/bin/model/decision-coverage.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import * as analysis from "../../compiler/bin/core/analysis.mjs";

const compiler=resolve(import.meta.dirname,"../../compiler");
const route=`module Parcel
version 1
external Lift {
  send move(pickup: Int, dropoff: Int, timeout: Duration) -> Ok | TimedOut | UncertainCrash
}
states v1 { Waiting terminal Done }
machine Parcel(lane: Int) uses Lift {
  init() => {
    send Lift.move(dropoff: lane, pickup: 7, timeout: 1s)
    enter Waiting
  }
  state Waiting {
    on Lift.move::{Ok | TimedOut | UncertainCrash} => enter Done
  }
}
`;

function replace(src,old,edit) {
  assert.equal(src.split(old).length,2,old);
  return src.replace(old,edit);
}

function build(dir,source,label) {
  writeFileSync(join(dir,"src/decision.rs"),source);
  const bin=join(dir,label);
  const {version}=JSON.parse(readFileSync(join(compiler,"package.json")));
  execFileSync("rustc",["--edition=2021","-C","debuginfo=0","src/main.rs","-o",bin],{
    cwd:dir, env:{...process.env,CARGO_MANIFEST_DIR:compiler,CARGO_PKG_VERSION:version}
  });
  return bin;
}

async function compare(dir,bin,file,swapped,read=inductionPlan,core=analysis) {
  const plan=read(bin,file);
  checkEffects(plan);
  const out=mkdtempSync(join(dir,"proof-"));
  const unit=core.structural(bin,file);
  core.prepare(unit);
  // Even the scratch compiler cannot certify the program when the
  // independent assignment check is absent. Query the untrusted raw
  // projection below to demonstrate why this refusal matters.
  if (swapped) assert.throws(()=>core.certify(unit,out),/Missing source correspondence/);
  else core.certify(unit,out);
  const {product}=await import("../../compiler/bin/core/graph.mjs");
  const model=unit.model ?? product(unit.input.graph,unit.observer);
  const [start]=model.steps;
  assert.equal(start.h.from,null);
  assert.equal(start.r.sends.length,1);
  const fields=start.r.sends[0].fields, lane=start.h.vars["start.lane"];
  // Establish exactly what this projection claims about the generated
  // values. Checking even the wrong projection against itself can pass.
  const pickup=swapped ? lane : "7", dropoff=swapped ? "7" : lane;
  const query=model.header+"\n(assert "+start.guard+")\n(check-sat)\n"+
    "(assert (or (distinct "+fields["sent.pickup"]+" "+pickup+") "+
    "(distinct "+fields["sent.dropoff"]+" "+dropoff+")))\n(check-sat)\n";
  const answers=execFileSync("z3",["-in","-smt2"],{input:query,encoding:"utf8"}).trim().split(/\s+/);
  assert.deepEqual(answers,["sat","unsat"]);
  const {machine}=await enforcedProgram(bin,file);
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"translation",nowMs:()=>0});
  try {
    for (const lane of [7,12]) {
      const id=String(lane);
      store.createInstance(machine,id,{lane});
      const row=store.db.prepare("SELECT kind,payload_json FROM outbox WHERE instance_id=?").get(id);
      assert.equal(row.kind,"Lift.move");
      const expected={pickup:7,dropoff:lane};
      const actual=JSON.parse(row.payload_json);
      assert.deepEqual(actual,swapped?{pickup:lane,dropoff:7}:expected);
      if (swapped && lane!==7) assert.notDeepEqual(actual,expected);
    }
  } finally {store.close();}
  return plan;
}

test("a proof and its executable can both swap two arguments until the source is checked",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"gamma-translation-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for (const name of ["src","starter"]) cpSync(join(compiler,name),join(dir,name),{recursive:true});
  const file=join(dir,"parcel.gamma"),other=join(dir,"ordered.gamma");
  writeFileSync(file,route);
  writeFileSync(other,replace(route,"dropoff: lane, pickup: 7","pickup: 7, dropoff: lane"));
  const good=await compare(dir,join(compiler,"target/release/gamma"),file,false);
  const src=readFileSync(join(dir,"src/decision.rs"),"utf8");
  const faulty=replace(src,"Some(name) => params.iter().find(|p| &p.name == name),",
    "Some(_) => params.get(resolved.len()),");
  const protectedBin=build(dir,faulty,"checked");
  execFileSync(protectedBin,["check",other]);
  const ts=join(dir,"parcel.ts"),tla=join(dir,"formal");
  for (const args of [["check",file],["build",file,ts],["explain",file],["tla",file,tla],
    ["__induction-plan",file],["__core-plan",file]]) {
    const result=spawnSync(protectedBin,args,{encoding:"utf8"});
    assert.equal(result.status,1,result.stderr);
    assert.equal(result.stdout,"");
    assert.match(result.stderr,/E0801.*line 9.*argument 1 .*Lift.move.*pickup/);
  }
  assert.ok(!existsSync(ts) && !existsSync(join(tla,"Parcel.tla")));
  const unchecked=build(dir,replace(faulty,"validate::validate(program, machine.as_ref())?;",
    "let _ = validate::validate(program, machine.as_ref());"),"unchecked");
  // Even if the first check disappears, the independent source
  // comparison should reject the two swapped payload fields.
  for (const views of [true,false]) {
    assert.throws(()=>inductionPlan(unchecked,file,undefined,{views}),
      /Solver values disagree.*Lift\.move(?=.*sent\.pickup)(?=.*sent\.dropoff)/);
  }
  // Keep the original negative control: remove the second check as
  // well in a scratch copy. There is no production switch for this.
  const copy=join(dir,"trial/compiler/bin/model");
  cpSync(join(compiler,"bin"),join(copy,".."),{recursive:true});
  symlinkSync(resolve(compiler,"../runtime"),join(dir,"trial/runtime"),"dir");
  const fileName=join(copy,"checked-plan.mjs");
  writeFileSync(fileName,replace(readFileSync(fileName,"utf8"),
    "plan.assignments = checkSourceAssignments(plan,guardOut);",""));
  const trial=await import(join(copy,"induction.mjs"));
  const replay=await import(join(copy,"../core/analysis.mjs"));
  const wrong=await compare(dir,unchecked,file,true,trial.inductionPlan,replay);
  assert.notEqual(good.digest,wrong.digest);
  assert.deepEqual(good.exitInventory,wrong.exitInventory);
});

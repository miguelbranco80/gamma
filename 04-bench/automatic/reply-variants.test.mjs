// Independent expected constructors and payloads. Check every saved
// certificate again, including the control that reopens a real database.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {countReplies} from "../../compiler/bin/model/reply-coverage.mjs";
import {directReplyStep} from "../../compiler/bin/model/reply-prefixes.mjs";
import {variantRule} from "../../compiler/bin/model/reply-variant-proof.mjs";
import {replayVariant} from "../../compiler/bin/model/reply-variant-run.mjs";
import {checkedVariants,replyVariants,variantSummary} from "../../compiler/bin/model/reply-variants.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const pocket=readFileSync(join(import.meta.dirname,"../auto-holdout/pocket/pocket-copy.gamma"),"utf8");

async function fixture(t,text) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-variants-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"app.gamma");
  writeFileSync(file,text);
  const flags=["verify",file,"--automatic","--json","--out",join(dir,"control")];
  const {status,projection}=JSON.parse(execFileSync(gamma,flags,{encoding:"utf8",timeout:60000,maxBuffer:16<<20}));
  assert.equal(status,"analyzed");
  const plan=inductionPlan(gamma,file,undefined,{views:true}),{digest}=plan;
  const report=await replyVariants(gamma,file,digest,projection,dir);
  assert.equal(report.status,"analyzed",report.error);
  const rows=checkedVariants(JSON.parse(JSON.stringify(report)),digest);
  for (const {proof,claim} of rows) {
    const script=readFileSync(join(dir,proof.file),"utf8");
    assert.equal(hash(script),proof.digest);
    const result=execFileSync("z3",["-in","-smt2"],{input:script,encoding:"utf8",timeout:10000});
    assert.deepEqual(result.trim().split(/\r?\n/),[...claim.cells.map(()=>"sat"),"unsat"]);
  }
  return {file,plan,digest,projection,report,rows,row:event=>rows.find(r=>r.event===event)};
}

const outcomes={
  "Album.inspect::Missing":["Finished","Unavailable"],
  "Album.inspect::TimedOut":["Finished","Unavailable"],
  "Album.inspect::Image":["Rendering","Saving"],
  "Album.save::Saved":["Finished","Ready"],
  "Album.save::Rejected":["Finished","Failed"],
  "Album.save::TimedOut":["LookingUp","Checking"],
  "Album.save::UncertainCrash":["LookingUp","Checking"],
  "Album.find::Found":["Finished","Ready"],
  "Album.find::Rejected":["Finished","Failed"],
  "Album.find::Missing":["Waiting","Unconfirmed"],
  "Album.find::TimedOut":["Waiting","Unconfirmed"],
};

function ready(inputs) {
  const {photo,compact}=inputs[0].init;
  const {sideways,width,height,transparent}=inputs[1].event.payload;
  const limit=compact?640:1600, max=Math.max(width,height,limit);
  const scaled=n=>Math.max(1,Math.floor(n*limit/max));
  const recipe={source:photo,width:scaled(sideways?height:width),height:scaled(sideways?width:height),
    format:transparent?"png":"jpeg"};
  return {tag:"Ready",value:{file:inputs.at(-1).event.payload,recipe}};
}

test("every PocketCopy reply has the exact public constructor and complete selected payload",async t=>{
  const {rows,report,digest,plan,file}=await fixture(t,pocket);
  const p=await enforcedProgram(gamma,file);
  const count=()=>countReplies(plan,p,{replyVariants:report}).totals;
  assert.equal(count().variant,11);
  assert.equal(count().open,0);
  const altered=structuredClone(report);
  altered.rows[0].examples.pop();
  assert.equal(countReplies(plan,p,{replyVariants:altered}).totals.open,11);
  assert.deepEqual(rows.map(r=>r.event).sort(),Object.keys(outcomes).sort());
  assert.equal(report.explored.stores,15);
  for (const {state,event,claim,examples} of rows) {
    assert.deepEqual(claim.cells.map(c=>[c.to,c.tag]),[outcomes[event]]);
    const [to,tag]=outcomes[event];
    for (const sample of examples) {
      const {inputs,prior,shown,reboots}=sample;
      assert.equal(prior.tag,state);
      assert.equal(sample.state.tag,to);
      assert.equal(inputs.at(-1).event.kind,event);
      assert.deepEqual(reboots,event==="Album.save::UncertainCrash"?
        [{attemptId:2,kind:"Album.save",atMs:0,boot:1}]:[]);
      assert.deepEqual(shown,tag==="Ready"?ready(inputs):{tag});
      if (to==="Finished") assert.deepEqual(sample.state.value,shown);
    }
    if (tag!=="Ready") continue;
    const [base,reply,image]=examples;
    assert.deepEqual(reply.inputs.slice(0,-1),base.inputs.slice(0,-1));
    assert.notEqual(reply.shown.value.file,base.shown.value.file);
    assert.deepEqual(reply.shown.value.recipe,base.shown.value.recipe);
    assert.deepEqual(image.inputs.at(-1),base.inputs.at(-1));
    assert.notDeepEqual(image.shown.value.recipe,base.shown.value.recipe);
    assert.deepEqual(image.shown.value.recipe,image.prior.value);
  }
  const lines=variantSummary(report,digest);
  assert.equal(lines.length,11);
  assert.ok(lines.includes("Rendering · Album.save::Saved → Finished · v1 = Ready(file = input, recipe = saved)."));
  assert.ok(lines.includes("LookingUp · Album.find::Found → Finished · v1 = Ready(file = input, recipe = saved)."));
  assert.doesNotMatch(lines.join("\n"),/#is_|#as_/);
  assert.match(variantSummary(report,digest,true)[0],/Ready\(file = input, recipe = saved\)/);
  assert.deepEqual(checkedVariants(report,"other"),[]);
  for (const edit of [
    r=>r.claim.cells[0].tag="Failed",r=>r.claim.cells[0].values.pop(),r=>r.examples.pop(),
    r=>r.proof.expected[1]="sat",r=>r.examples[0].shown.value.file="wrong",
  ]) {
    const stale=structuredClone(report);
    edit(stale.rows.find(r=>r.event==="Album.save::Saved"));
    assert.deepEqual(variantSummary(stale,digest),[]);
  }
});

test("an incorrect tag, source, display, saved term or SQLite commit cannot support the same proof",async t=>{
  const {file,plan,projection,row}=await fixture(t,pocket);
  const p=await enforcedProgram(gamma,file), fresh=await enforcedProgram(gamma,file,p);
  const saved=row("Album.save::Saved"), rejected=row("Album.save::Rejected");
  const propose=(job,edit)=>{
    const cells=structuredClone(job.claim.cells);
    edit(cells[0]);
    return ()=>variantRule(plan,p,projection,job,cells);
  };
  assert.throws(propose(rejected,c=>c.tag="Cancelled"),/conflicting/);
  assert.throws(propose(saved,c=>c.values.find(v=>v.tail===".file").value={key:"saved.source"}),/conflicting/);
  assert.throws(propose(saved,c=>c.values.find(v=>v.tail===".recipe.width").value={key:"saved.height"}),/conflicting/);
  assert.throws(propose(saved,c=>c.values.pop()),/Incomplete selected/);
  const mutate=edit=>{
    const other=structuredClone(plan);
    edit(other.handlers.find(h=>h.event===saved.event).routes[0],other);
    return ()=>variantRule(other,p,projection,saved);
  };
  assert.throws(mutate(r=>r.updates["saved.#is_Cancelled"]="true"),/conflicting/);
  assert.throws(mutate(r=>delete r.views.fields["v1.#is_Failed"]),/Missing constructor/);
  // Even an identical omission in both projections must fail the wire schema check.
  assert.throws(mutate((r,other)=>{
    delete r.views.fields["v1.#as_Ready.recipe.width"];
    delete r.views.shape["v1.#as_Ready.recipe.width"];
    delete r.updates["saved.#as_Ready.recipe.width"];
    delete other.states.find(s=>s.tag==="Finished").slots["saved.#as_Ready.recipe.width"];
  }),/Incomplete variant payload/);
  const swapped=structuredClone(projection);
  swapped.views["v1.tag"].Rendering="Checking";
  assert.throws(()=>variantRule(plan,p,swapped,row("Album.inspect::Image")),/conflicting/);

  const path=[];
  for (const input of saved.examples[0].inputs) path.push(directReplyStep(p,path.at(-1)?.frame,input,new Set()));
  const replay=patch=>replayVariant({...fresh,...patch},path,saved.claim,0);
  const views={v1(state){
    const shown=fresh.views.v1(state);
    if (shown.tag==="Ready") shown.value.file=shown.value.recipe.source;
    return shown;
  }};
  await assert.rejects(replay({views}),/Different public constructor or payload/);
  const machine={...fresh.machine,step(...args){
    const decision=fresh.machine.step(...args);
    if (args[1].kind===saved.event) decision.nextState.value={tag:"Cancelled"};
    return decision;
  }};
  await assert.rejects(replay({machine}),/SQLite stored a different variant/);
});

test("one-line source edits change the proved tag and the payload origin independently",async t=>{
  const changedTag=await fixture(t,pocket.replace("enter Finished(Unavailable)","enter Finished(Failed)"));
  assert.equal(changedTag.row("Album.inspect::Missing").claim.cells[0].tag,"Failed");
  const changedCopy=await fixture(t,pocket.replace("file: file, recipe: recipe","file: recipe.source, recipe: recipe"));
  for (const event of ["Album.save::Saved","Album.find::Found"]) {
    const {claim,examples:[sample]}=changedCopy.row(event);
    assert.deepEqual(claim.cells[0].values.find(v=>v.tail===".file").value,{key:"saved.source"});
    assert.notEqual(sample.shown.value.file,sample.inputs.at(-1).event.payload);
    assert.equal(sample.shown.value.file,sample.prior.value.source);
  }
});

const pass=`module Pass
version 1

type Reading { zone: Nat, card_id: String, paid: Bool }
type Stamp { counter_code: String, badge: String, row: Nat, valid: Bool }
type Permit = Pending | Refused | Issued(Stamp) | CallDesk(String)
type Board { permit_status: Permit }
external Desk {
  send readonly scan(counter: String, timeout: Duration) -> Scanned(Reading) | Busy | TimedOut
}
event { Cancel }
states v1 { Checking terminal Final(Permit) terminal Delayed(String) }
machine Pass(counter: String) uses Desk {
  init() => { send Desk.scan(counter, timeout: 2s) enter Checking }
  state Checking {
    on Cancel => enter Final(Refused)
    on Desk.scan::Scanned(r) => {
      if r.zone == 719 {
        enter Final(Issued(Stamp { counter_code: counter, badge: r.card_id, row: r.zone, valid: r.paid }))
      } else { enter Final(Refused) }
    }
    on Desk.scan::Busy => enter Delayed(counter)
    on Desk.scan::TimedOut => enter Final(Refused)
  }
}
view v1 -> Board {
  Checking => Board { permit_status: Pending }
  Final(out) => Board { permit_status: out }
  Delayed(code) => Board { permit_status: CallDesk(code) }
}`;

test("a second program returns different constructors in one state and wraps a scalar in another",async t=>{
  const {row,rows,report,digest}=await fixture(t,pass);
  assert.equal(rows.length,3);
  const scanned=row("Desk.scan::Scanned"), busy=row("Desk.scan::Busy");
  assert.deepEqual(scanned.field,{view:"v1",to:["permit_status"],type:"Permit"});
  assert.deepEqual(scanned.claim.cells.map(c=>[c.to,c.tag]),[["Final","Issued"],["Final","Refused"]]);
  for (const {inputs,shown} of scanned.examples) {
    const {zone,cardId,paid}=inputs.at(-1).event.payload;
    assert.deepEqual(shown,zone===719?{tag:"Issued",value:{
      counterCode:inputs[0].init.counter,badge:cardId,row:719,valid:paid,
    }}:{tag:"Refused"});
  }
  assert.ok(scanned.examples.some(e=>e.shown.value?.counterCode!==e.shown.value?.badge));
  for (const {inputs,shown} of busy.examples) assert.deepEqual(shown,{tag:"CallDesk",value:inputs[0].init.counter});
  const lines=variantSummary(report,digest);
  assert.match(lines.join("\n"),/if input.zone = 719 → Final · v1.permit_status = Issued/);
  assert.match(lines.join("\n"),/if input.zone ≠ 719 → Final · v1.permit_status = Refused/);
});

test("an unsupported nested payload leaves the entire reply open, including its simpler arm",async t=>{
  const complex=pass.replace("valid: Bool","valid: Option<Bool>").replace("valid: r.paid","valid: Some(r.paid)");
  const {rows,report,digest}=await fixture(t,complex);
  assert.equal(rows.length,2);
  const open=report.rows.find(r=>r.event==="Desk.scan::Scanned");
  assert.equal(open.status,"open");
  assert.match(open.reason,/variant payload/);
  assert.doesNotMatch(variantSummary(report,digest).join("\n"),/Scanned/);
});

import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {readSafety} from "../../compiler/bin/model/read-safety.mjs";
import {remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {countReplies,coverageLines} from "../../compiler/bin/model/reply-coverage.mjs";
import {RequestMismatch} from "../../compiler/bin/model/replay-commands.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const source=name=>readFileSync(new URL("../"+name+".gamma",import.meta.url),"utf8");
const poll=source("exp11-encore/original");
const recall=source("exp9-field-recalls/main");
const copy=v=>JSON.parse(JSON.stringify(v));
const ticket=x=>x.rows.find(r=>r.event==="Crew.dispatch::Issued");
const reseal=({evidence,...r})=>({...r,evidence:hash(JSON.stringify(r))});

async function inspect(t,app) {
  const {file}=fixture(t,app);
  const program=await enforcedProgram(gamma,file), d=program.info.digest;
  const plan=inductionPlan(gamma,file,d);
  const replies=copy(await remoteRules(gamma,file,d)), reads=copy(await readSafety(gamma,file,d));
  assert.equal(replies.status,"analyzed",replies.error);
  assert.equal(reads.status,"analyzed",reads.error);
  const count=(remoteRules=replies,readSafety=reads,p=program)=>countReplies(plan,p,{remoteRules,readSafety});
  return {program,reads,replies,count};
}

test("the whole option on a receipt depends on a matching answer",async t=>{
  const {count,program,replies,reads}=await inspect(t,poll);
  const result=count(), {commits}=result;
  assert.equal(result.totals.rows,16);
  assert.equal(result.totals.open,0);
  for (const event of ["Playlist.book::Booked","Playlist.find::Found"]) {
    const a=commits.values.find(v=>v.event===event);
    assert.equal(a.method,"direct");
    assert.deepEqual(a.cases.map(c=>[c.state,c.formula.record.find(x=>x.name==="pick").value]),
      [["Booked",{tag:"Some",payload:{from:"saved"}}],["Investigate",{tag:"None"}]]);
    const {examples}=replies.rows.find(r=>r.event===event);
    assert.equal(examples.length,2);
    for (const e of examples) {
      const receipt=e.inputs.at(-1).event.payload;
      const match=JSON.stringify(receipt)===JSON.stringify(e.prior.value);
      assert.deepEqual(e.views.v1,match?{phase:"Booked",pick:{tag:"Some",value:receipt}}:
        {phase:"Investigate",pick:{tag:"None"}});
    }
  }
  assert.equal(count(null).commits,undefined);
  assert.equal(count(replies,null).commits,undefined);
  assert.equal(count({...replies,digest:"old"}).commits,undefined);
  assert.equal(count(replies,{...reads,digest:"old"}).commits,undefined);
  assert.throws(()=>count(replies,reads,{...program,views:{v1:()=>0}}),RequestMismatch);
  const altered=copy(replies);
  altered.rows.find(r=>r.event==="Playlist.find::Found").examples[0].views.v1.pick={tag:"None"};
  assert.throws(()=>count(reseal(altered)),RequestMismatch);
  const shown=coverageLines(result,result.digest).join("\n");
  assert.match(shown,/At commit in Booked.*Some\(saved\)/);
  assert.match(shown,/At commit in Investigate.*None/);
  commits.values.pop();
  assert.deepEqual(coverageLines(result,result.digest),[]);
});

test("an earlier move and notice can replace the visible ticket with the next yard",async t=>{
  const {count,replies}=await inspect(t,recall);
  const result=count();
  assert.equal(result.totals.composed,6);
  const a=result.commits.values.find(r=>r.event==="Crew.dispatch::Issued");
  assert.equal(a.method,"prefix");
  assert.deepEqual(a.cases.map(({state,formula})=>[state,formula]),[
    ["Ready",{from:"saved.ticket"}],
    ["Sending",{join:[{literal:"Sending to "},{from:"saved.yard"}]}]
  ]);
  const row=ticket(replies), trace=row.commit.replacement;
  const [first,last,notice,other]=trace.batch.before;
  assert.deepEqual([first.kind,last.kind,notice.kind,other.kind],["Move","Move","Notice","Move"]);
  assert.notEqual(first.payload.yard,last.payload.yard);
  assert.equal(trace.views.v1,"Sending to "+last.payload.yard);
  for (const change of [r=>r.examples[0],r=>r.buffered[0],r=>r.commit.extended[0],r=>r.commit.replacement]) {
    const x=copy(replies);
    change(ticket(x)).views.v1="Something else";
    assert.throws(()=>count(reseal(x)),e=>e instanceof RequestMismatch && /committed/.test(e.message));
  }
  // A proof of just the answer to the reply loses the queued moves.
  const missing=copy(replies);
  ticket(missing).commit={status:"open"};
  const partial=count(reseal(missing));
  assert.equal(partial.totals.open,1);
  assert.equal(partial.answers.find(a=>a.method==="open").event,"Crew.dispatch::Issued");
});

test("the public formula follows a display edit even if the ticket still gets saved",async t=>{
  const changed=recall.replace("Ready(log) => log.ticket",
    'Ready(log) => if log.latest == 0 { "No orders" } else { "Order on file" }');
  const {file,dir}=fixture(t,changed), out=join(dir,"review");
  const full=execFileSync(gamma,["review",file,"--out",out],{timeout:180000,encoding:"utf8"});
  const r=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(r.status,"analyzed");
  const {replyCoverage:c,readSafety:reads,remoteRules:remote}=r.evidence;
  assert.deepEqual([c.totals.rows,c.totals.composed,c.totals.open],[6,6,0]);
  assert.equal(c.commits.remote,remote.evidence);
  assert.equal(c.commits.reads,reads.evidence);
  assert.match(full,/At commit in Ready.*Order on file/);
  assert.match(decisionLines(r).join(" "),/Order on file/);
  assert.ok(coverageLines(c,c.digest,r.evidence).length);
  const stale=copy(r.evidence);
  stale.readSafety.versions[0].arms.pop();
  assert.deepEqual(coverageLines(c,c.digest,stale),[]);
  const partial=copy(r.evidence);
  ticket(partial.remoteRules).buffered.pop();
  assert.deepEqual(coverageLines(c,c.digest,partial),[]);
  const e=ticket(remote).examples[0];
  assert.equal(e.views.v1,e.state.value.latest===0?"No orders":"Order on file");
});

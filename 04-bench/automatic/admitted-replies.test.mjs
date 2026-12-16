import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { compile,hash } from "../../compiler/bin/model/load.mjs";
import { admittedReplies } from "../../compiler/bin/model/admitted-replies.mjs";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { checkFresh,guardedCompletion } from "../../compiler/bin/model/view-completion-fresh.mjs";
import { invoke } from "./bare.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const search=`module Search
version 1
type Card { label_text: String, owner_id: String }
external Desk {
  send readonly find(ticket: String, timeout: Duration)
    -> Found(Card) | Located(String) | TimedOut
}
task Find(ticket: String) -> String key ticket uses Desk {
  let answer: String = await Desk.find(ticket, timeout: 3s) as Looking {
    Found(card) => resume card.label_text
    Located(code) => resume code
    TimedOut => retry
  }
  return answer
}
view v1 -> String {
  Looking => "Pending"
  Returned(answer) => answer
}
`;
function rules(first,second) {
  return search+`contract {
  enforce status_one on Desk.find::Found(req, card) => ${first}
  enforce status_two on Desk.find::Located(req, code) => ${second}
}`;
}
const proper=rules('card.label_text != "Pending"','code != "Pending"');
function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-admit-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return {dir,file:join(dir,"main.gamma")};
}
function review(t,source) {
  const {dir,file}=setup(t);
  writeFileSync(file,source);
  const run=invoke(dir,bin,["review","main.gamma","--out","report"]);
  assert.equal(run.status,0,run.stdout+run.stderr);
  const {evidence:e}=JSON.parse(readFileSync(join(dir,"report/report.json")));
  const {viewCompletion:c,viewAmbiguity:a}=e.currentExecutions;
  assert.equal(c.versions[0].writes[0].status,"open");
  assert.equal(a.status,"sampled",a.error);
  return {dir,file,a,g:a.guarded,v:a.guarded?.versions[0],text:run.stdout,projection:e.current.projection};
}

test("conditional proof links the matching reply, survives Z3 replay and requires a guarded run",async t=>{
  const {dir,file,a,g,v,text}=review(t,proper);
  assert.match(text,/With reply rules enabled.*v1 means unfinished when it reads "Pending"/);
  assert.equal(a.questions.length,0);
  assert.deepEqual(g.replyRules.sites.map(s=>s.linked),
    [["context.ticket","reply.value.labelText","reply.value.ownerId"],["context.ticket","reply.value"]]);
  assert.deepEqual(g.sample.readings.map(r=>r.done),[false,true]);
  const [r]=v.writes;
  assert.equal(r.status,"separated");
  assert.deepEqual(r.unfinished,{values:["Pending"],other:false});
  assert.equal(r.terminal.other,true);
  const proof=join(dir,"report/current",r.proof.file);
  assert.equal(hash(readFileSync(proof)),r.proof.digest);
  assert.deepEqual(execFileSync("z3",[proof],{encoding:"utf8"}).trim().split(/\s+/),r.proof.expected);
  const p=await enforcedProgram(bin,file);
  writeFileSync(file,proper.replace("label_text !=","owner_id !="));
  assert.throws(()=>admittedReplies(bin,file,inductionPlan(bin,file),p),/Different reply/);
});

test("one wrong field or one unguarded alternative suffices to restore the collision",t=>{
  for (const [source,event] of [
    [proper.replace("label_text !=","owner_id !="),"Found"],
    [proper.replace('code != "Pending"','code != "Blocked"'),"Located"],
    [proper.replace(/^  enforce status_two.*$/m,""),"Located"],
  ]) {
    const {v,a,text}=review(t,source);
    assert.equal(v.writes[0].status,"open");
    assert.doesNotMatch(text,/With reply rules enabled/);
    assert.equal(a.questions[0].history.inputs.at(-1).event.kind,"Desk.find::"+event);
  }
  const denied=review(t,rules("false","false"));
  assert.equal(denied.v.writes[0].status,"open");
  assert.equal(denied.g.sample,undefined);
  assert.doesNotMatch(denied.text,/With reply rules enabled/);
});

test("two independent predicates, four answers each and a text never mentioned by either rule",async t=>{
  const {file}=setup(t);
  const {projection}=review(t,proper);
  const labels=["Pending","Ready","Done","other🚲"];
  const deny=[null,...labels.slice(0,3)];
  let accepted=0,refused=0,separated=0;
  for (const left of deny) for (const right of deny) {
    const reject=(field,name)=>name===null?"true":field+" != "+JSON.stringify(name);
    writeFileSync(file,rules(reject("card.label_text",left),reject("code",right)));
    const p=await enforcedProgram(bin,file);
    const {versions:[v]}=guardedCompletion(bin,file,p,projection,["v1"]);
    const {bindings:{openFind}}=await compile(bin,file);
    let result;
    let overlap=false;
    let id=0;
    for (const name of ["Found","Located"]) for (const label of labels) {
      // Separate stores isolate a refusal that can leave its claim live.
      const testService=openFind({db:":memory:",externals:{Desk:{find:()=>result}}});
      try {
        const ticket=testService.for("r").submit(String(++id),{});
        const before=ticket.status("v1");
        assert.equal(before,"Pending");
        result={tag:name,value:name==="Found"?{labelText:label,ownerId:"owner"}:label};
        if ((name==="Found"?left:right)===label) {
          await assert.rejects(testService.step(),e=>e.name==="ContractError");
          refused++;
          assert.equal(ticket.status("v1"),before);
          continue;
        }
        assert.equal(await testService.step(),1);
        const actual=ticket.status("v1");
        accepted++;
        assert.equal(actual,label);
        if (actual===before) overlap=true;
        assert.equal(checkFresh(v,{v1:actual},true),undefined);
      } finally {await testService.close();}
    }
    assert.equal(v.writes[0].status,overlap?"open":"separated");
    separated+=Number(!overlap);
  }
  assert.deepEqual({accepted,refused,separated},{accepted:104,refused:24,separated:1});
});

test("a rule comparing against the request can rule out a pending label only for that issued value",async t=>{
  const {file}=setup(t);
  const {projection}=review(t,proper);
  const labels=["Pending","Leave","untouched🚲"];
  for (const sent of ["Pending","Leave"]) {
    const text=rules('req != "private" && card.label_text != req','code != req && req != "ignored"')
      .replace("await Desk.find(ticket,","await Desk.find("+JSON.stringify(sent)+",");
    writeFileSync(file,text);
    const p=await enforcedProgram(bin,file);
    const g=guardedCompletion(bin,file,p,projection,["v1"]);
    assert.deepEqual(g.replyRules.sites.map(s=>s.requests.every(r=>r.linked.includes("request.ticket"))),[true,true]);
    const [v]=g.versions;
    assert.equal(v.writes[0].status,sent==="Pending"?"separated":"open");
    const {bindings:{openFind}}=await compile(bin,file);
    for (const label of labels) for (const tag of ["Found","Located"]) {
      const service=openFind({db:":memory:",externals:{Desk:{find:()=>({
        tag,value:tag==="Found"?{labelText:label,ownerId:"visitor"}:label
      })}}});
      try {
        const ticket=service.for("r").submit("t",{});
        assert.equal(ticket.status("v1"),"Pending");
        if (label===sent) await assert.rejects(service.step(),e=>e.name==="ContractError");
        else {
          assert.equal(await service.step(),1);
          assert.equal(ticket.status("v1"),label);
          assert.equal(checkFresh(v,{v1:label},true),undefined);
        }
      } finally {await service.close();}
    }
  }
});

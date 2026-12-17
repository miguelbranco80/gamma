import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {callerChoices} from "../../compiler/bin/model/caller-brief.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {matchLines} from "../../compiler/bin/model/reply-table-text.mjs";
import {startRules} from "../../compiler/bin/model/start-replay.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const read=name=>readFileSync(join(import.meta.dirname,"../aircheck",name),"utf8");
const station=read("desk.gamma"), edits=JSON.parse(read("edits.json"));

function program(id) {
  const {before,after,line}=edits.find(e=>e.id===id);
  const lines=station.split("\n");
  assert.equal(lines[line-1],before);
  lines[line-1]=after;
  return lines.join("\n");
}

async function report(t,source) {
  const {file,dir}=fixture(t,source);
  const {digest}=inductionPlan(gamma,file,undefined,{events:true});
  const e={startRules:await startRules(gamma,file,digest,dir),eventRules:await eventRules(gamma,file,digest,dir)};
  return {e,digest,text:callerChoices(e,digest).join("\n")};
}

test("follow the real start, callers and receipt in a short review",t=>{
  const {file,dir}=fixture(t,station), out=join(dir,"review");
  const text=execFileSync(gamma,["review",file,"--brief","--out",out],{encoding:"utf8",timeout:90000});
  const r=JSON.parse(readFileSync(join(out,"report.json"))), e=r.evidence, digest=e.currentInduction.digest;
  const original=structuredClone(r);
  assert.equal(text,brief(r,out)+"\n");
  assert.deepEqual(r,original);
  const lines=text.trimEnd().split("\n");
  assert.ok(lines.length<=11 && lines.every(s=>s.length<=128));
  assert.match(lines[1],/start.stop > start.start .* \+ 2 ≤ start.budget → Open. Else Rejected/);
  assert.match(lines[2],/Open\/Signed \+ Pull .*input.by = start.producer → Withdrawn. Else stay/);
  assert.match(lines[3],/input.dj = start.producer → stay. Else if start.live → Signed\(input.dj\). Else Sending/);
  assert.match(lines[4],/input.dj ≠ saved and input.dj ≠ start.producer → Sending. Else stay\./);
  assert.match(lines[5],/save & queue Playout.add.cut .* length = start.stop − start.start/);
  assert.match(text,/Found → v1 .* cue, length, reel, start match saved → "Queued". Else "Cue taken"/);
  assert.match(text,/reply tables assume commits and successful reads/);
  assert.deepEqual(callerChoices(e,digest+"x"),[]);
  assert.deepEqual(matchLines(e.replyTables,digest+"x"),[]);
  const row=e.replyTables.rows.find(x=>x.operation==="Playout.find");
  row.claim.entries.find(c=>c.event.endsWith("::Found")).cells[0].condition.all.pop();
  assert.deepEqual(matchLines(e.replyTables,digest),[]);
  e.startRules.claim.cells[0].to="stale";
  assert.doesNotMatch(brief(r),/Start ·/);
  r.evidence=structuredClone(original.evidence);
  r.evidence.eventRules.rows[1].examples.pop();
  assert.doesNotMatch(brief(r),/Start ·|Open\/Signed/);
  r.evidence=structuredClone(original.evidence);
  r.evidence.currentExecutions.program.ignoredEnforcements=1;
  assert.doesNotMatch(brief(r),/Start ·/);
  for (const status of ["unverified","invalid","failed"]) {
    const x=structuredClone(original);
    x.status=status;
    assert.doesNotMatch(brief(x),/Start ·/);
  }
});

test("asking for restart trials keeps the decision and the saved caller visible",t=>{
  const {file,dir}=fixture(t,program("db0b08727eb6")),out=join(dir,"review");
  const text=execFileSync(gamma,["review",file,"--brief","--recover","--out",out],{encoding:"utf8",timeout:90000});
  const r=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(r.status,"analyzed");
  const original=structuredClone(r);
  assert.equal(text,brief(r,out)+"\n");
  assert.deepEqual(r,original);
  assert.match(text,/stay and set saved = input.dj/);
  assert.match(text,/Restart tests .* process kills/);
  assert.match(text,/program repeated Playout.add.* exact deduplication/);
  assert.match(text,/if cue, length, reel, start match saved/);
  const lines=text.trimEnd().split("\n");
  assert.ok(lines.length<=13 && lines.every(s=>s.length<=128));
  delete r.evidence.recovery;
  const normal=brief(r,out).split("\n");
  assert.ok(normal.length<=11);
  assert.deepEqual(lines.filter(s=>!/Restart tests|program repeated/.test(s)),normal);
  r.evidence.recovery={status:"unsupported",message:"No restart here"};
  const unsupported=brief(r,out);
  assert.match(unsupported,/Recovery unsupported/);
  assert.ok(unsupported.split("\n").length<=11);
});

test("distinguish the two roles, a changed stay, the opening test and an extra two seconds",async t=>{
  const cases=[
    ["210008ffb188",/Signed \+ Pull · input.by = saved → Withdrawn/],
    ["f55f8ac56f53",/not start.live → Sending. Else if input.dj = start.producer → stay. Else Signed/],
    ["db0b08727eb6",/Else stay and set saved = input.dj/],
    ["d2cc497d18b5",/input.dj = start.producer → Open/],
    ["429610a60c2f",/\+ 2 < start.budget/],
    ["8944bf480356",/start.stop ≥ start.start/],
    ["96cf8956253c",/Signed \+ Sign → Sending .* length = \(start.stop − start.start\) \+ 2/],
    ["bc8491f22d6a",/Open \+ Sign → Sending .* length = start.stop\./]
  ];
  for (const [id,pattern] of cases) {
    const {text}=await report(t,program(id));
    assert.match(text,pattern,id);
    assert.ok(text.split("\n").every(line=>line.length<=126));
  }
});

const club=`module Club version 1
event { Admit { name: String, member: Bool } }
states v1 { Waiting terminal Inside(String) terminal Closed }
machine Club(smoke: Bool, barred: String) {
  init() => if smoke { enter Closed } else { enter Waiting }
  state Waiting {
    on Admit(p) => if p.name == barred { stay Waiting }
      else if p.member { enter Inside(p.name) } else { enter Closed }
  }
}`;

test("another desk has no service and a name that must survive the decision",async t=>{
  const {e,digest,text}=await report(t,club);
  assert.match(text,/Closed.*Waiting|Waiting.*Closed/);
  assert.match(text,/Inside\(input.name\)/);
  assert.match(text,/input.name [=≠] start.barred/);
  assert.match(text,/input.member/);
  e.eventRules.truncated=true;
  assert.deepEqual(callerChoices(e,digest),[]);
  for (const name of ["two  words","a".repeat(144)]) {
    const edit=club.replace("Inside(p.name)",'Inside("'+name+'")');
    assert.equal((await report(t,edit)).text,"");
  }
});

test("a queued record cannot be summarized as the saved value if one field differs",async t=>{
  const other=station.replace("send Playout.add(cut,","send Playout.add(cut with { cue: reel },");
  assert.notEqual(other,station);
  const {text,e}=await report(t,other);
  assert.equal(e.eventRules.rows.filter(r=>r.status==="proved").length,4);
  assert.equal(text,"");
});

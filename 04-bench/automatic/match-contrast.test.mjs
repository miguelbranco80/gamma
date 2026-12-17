import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {test} from "node:test";
import {execFileSync} from "node:child_process";
import {join} from "node:path";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {checkedMatchContrasts,matchContrast,matchContrastLines,matchRuleLines} from "../../compiler/bin/model/match-contrast.mjs";
import {programs} from "../exp12-transfer/edits.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const source=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
const transfer=programs(source("exp12-transfer/original.gamma"));
const depot=source("auto-holdout/supply/app.gamma");
const library=source("exp6-first-use/library/main.gamma");
const arrival=`
module Arrival
version 1
type Badge { desk_id: String, number: Nat }
event { Check { badge: Badge, guest: Bool } }
external Lamp {
  send blink(desk: String, timeout: Duration) -> Seen | TimedOut | UncertainCrash
}
states v1 { Waiting Signalling terminal Done }
machine Arrival(desk: String, number: Nat) uses Lamp {
  init() => enter Waiting
  state Waiting {
    on Check(e) => {
      if desk == e.badge.desk_id || number == e.badge.number {
        send Lamp.blink(desk, timeout: 1s)
        enter Signalling
      } else { stay Waiting }
    }
  }
  state Signalling {
    ignore Check
    on Lamp.blink::{Seen | TimedOut | UncertainCrash} => enter Done
  }
}
`;
const either="desk == e.badge.desk_id || number == e.badge.number";

async function inspect(t,body=arrival) {
  const {file,dir}=fixture(t,body);
  const {digest}=inductionPlan(gamma,file,undefined,{events:true});
  const evidence={eventRules:await eventRules(gamma,file,digest)};
  assert.equal(evidence.eventRules.status,"analyzed",evidence.eventRules.error);
  const run=out=>matchContrast(gamma,file,digest,evidence,out);
  const report=JSON.parse(JSON.stringify(await run(dir)??null));
  const rows=checkedMatchContrasts(report,digest);
  const lines=matchContrastLines(report,digest);
  return {file,dir,digest,evidence,run,report,rows,lines};
}

// Every case has a witness and excludes the opposite answer. Reopen
// the script with the expected answers from the independent oracle.
function verify(result,outcomes,clock=false) {
  const {rows,report,dir}=result;
  assert.equal(report?.status,"sampled",report?.error??report?.gaps.join(" "));
  assert.equal(rows.length,1);
  const [row]=rows;
  assert.equal(row.runs.length,outcomes.length);
  assert.equal(report.explored.stores,outcomes.length);
  assert.deepEqual(row.accepted,outcomes.flatMap((yes,i)=>yes?[i]:[]));
  const answers=outcomes.flatMap(yes=>yes?["sat","unsat"]:["unsat","sat"]);
  rerunProof(row,dir,[...(clock?["unsat","sat","unsat"]:["unsat"]),...answers]);
  return row;
}

for (const {id,source:body} of transfer.filter(x=>["original","m02","m03","m07","m10","m14"].includes(x.id)))
  test(id+" checks both single changes, both together and the original match",async t=>{
    const result=await inspect(t,body);
    const either=id==="m03";
    const row=verify(result,[false,either,either,true],true);
    const [line]=matchRuleLines(result.report,result.digest);
    const gate="now "+(id==="m10"?"<=":"<")+" saved.deadline";
    const condition=either?"(input.dock = start.dock or input.van = start.van)":
      "input.dock = start.dock and input.van = start.van";
    assert.equal(line,"Proved · On a successful decision, Scanning + Scan queues Fleet.hold exactly when "+
      gate+" and "+condition+".");
    assert.deepEqual(row.gate,{op:id==="m10"?"<=":"<",ref:"saved.deadline"});
    assert.deepEqual(row.fields.map(x=>[x.input,x.ref]),[["input.dock","start.dock"],["input.van","start.van"]]);
    const base=row.runs[3], [{init}]=base.inputs, last=base.inputs.at(-1);
    const {payload:scan}=last.event;
    assert.equal(last.atMs,89999);
    assert.deepEqual(scan,{dock:init.dock,van:init.van});
    for (const [i,{inputs,calls,state}] of row.runs.entries()) {
      const {event,atMs}=inputs.at(-1), {dock,van}=event.payload;
      assert.deepEqual(inputs.slice(0,-1),base.inputs.slice(0,-1));
      assert.deepEqual([atMs,event.eventId],[last.atMs,last.event.eventId]);
      assert.equal(dock===init.dock,i===1 || i===3);
      assert.equal(van===init.van,i>=2);
      const requested=either?dock===init.dock || van===init.van:dock===init.dock && van===init.van;
      assert.equal(state.tag,requested?"Reserving":"Scanning");
      assert.deepEqual(calls.map(c=>c.kind),requested?["Fleet.inspect","Fleet.hold"]:["Fleet.inspect"]);
      if (!requested) continue;
      const write=calls[1];
      assert.deepEqual([write.readonly,write.atMs,write.timeoutMs,write.safeUntilMs],
        [false,atMs,5000,id==="m07"?179999:90000]);
      assert.deepEqual(write.payload,{order:row.prior.value.order});
    }
    assert.match(result.lines[0],either?/just Scan.dock, just Scan.van or both.*same Fleet.hold call.*neither/:
      /both Scan.dock and Scan.van called Fleet.hold.*either or both/);
  });

for (const allow of [false,true]) test("a saved text and count require "+(allow?"either":"both"),async t=>{
  const body=allow?depot.replace("offer.move.destination && scan.units","offer.move.destination || scan.units"):depot;
  const row=verify(await inspect(t,body),[false,allow,allow,true],true);
  const {move}=row.prior.value;
  assert.deepEqual(row.fields.map(f=>f.ref),["saved.move.destination","saved.move.units"]);
  for (const [i,run] of row.runs.entries()) {
    const {destination,units}=run.inputs.at(-1).event.payload;
    assert.equal(destination===move.destination,i===1 || i===3);
    assert.equal(units===move.units,i>=2);
    const call=allow?destination===move.destination || units===move.units:destination===move.destination && units===move.units;
    assert.deepEqual(run.calls.map(c=>c.kind),call?["Pool.stock","Pool.space","Pool.move"]:["Pool.stock","Pool.space"]);
    if (call) assert.deepEqual(run.calls[2].payload,{load:move});
  }
});

for (const invert of [false,true]) test("one caller field changes the state "+(invert?"on mismatch":"on match"),async t=>{
  const result=await inspect(t,invert?library.replace("e.patron == loan.patron","e.patron != loan.patron"):library);
  const row=verify(result,[invert,!invert]);
  assert.deepEqual(row.runs.map(x=>x.state.tag),invert?["Issued","Held"]:["Held","Issued"]);
  for (const run of row.runs) {
    const [,hold,issue]=run.inputs;
    const equal=issue.event.payload.patron===hold.event.payload.patron;
    assert.equal(run.state.tag,(invert?!equal:equal)?"Issued":"Held");
    assert.deepEqual(run.calls,[]);
  }
  assert.match(result.lines[0],invert?/matching Issue.patron.*in Held.*only Issue.patron led to Issued/:
    /matching Issue.patron.*led to Issued.*only Issue.patron.*in Held/);
});

test("intentionally interchangeable identifiers retain nested wire fields and neutral wording",async t=>{
  const result=await inspect(t), row=verify(result,[false,true,true,true]);
  for (const {inputs,calls} of row.runs) {
    const [{init},{event:{payload:{badge}}}]=inputs;
    assert.equal(calls.length,Number(badge.deskId===init.desk || badge.number===init.number));
  }
  assert.match(result.lines[0],/just Check.badge.desk_id, just Check.badge.number or both.*Lamp.blink/);
  assert.doesNotMatch(result.lines[0],/bug|fault|wrong|should|must|always|never/i);
});

test("two successful matches can hand off different payloads",async t=>{
  const result=await inspect(t,arrival.replace("Lamp.blink(desk,","Lamp.blink(e.badge.desk_id,"));
  const {runs}=verify(result,[false,true,true,true]);
  assert.notDeepEqual(runs[1].calls,runs[2].calls);
  assert.match(result.lines[0],/or both called Lamp.blink/);
  assert.doesNotMatch(result.lines[0],/same/);
});

test("reversing the operands and the tests preserves the field order and the explanation",async t=>{
  const a=await inspect(t);
  const b=await inspect(t,arrival.replace(either,"e.badge.number == number || e.badge.desk_id == desk"));
  const outcomes=[false,true,true,true];
  assert.deepEqual(verify(a,outcomes).fields,verify(b,outcomes).fields);
  assert.deepEqual(a.lines,b.lines);
});

test("exactly one is distinct from either or both",async t=>{
  const result=await inspect(t,arrival.replace(either,"(desk == e.badge.desk_id) != (number == e.badge.number)"));
  verify(result,[false,true,true,false]);
  assert.match(result.lines[0],/exactly one.*both or neither/);
});

test("a queued write at its own cutoff is no evidence of an adapter call",async t=>{
  const expired=arrival.replace("timeout: Duration)","timeout: Duration, safe_until: Instant)")
    .replaceAll("Seen | TimedOut","Seen | Expired | TimedOut").replace("timeout: 1s)","timeout: 1s, safe_until: now)");
  const {report,rows,evidence}=await inspect(t,expired);
  assert.ok(evidence.eventRules.rows[0].examples.some(x=>x.request?.kind==="Lamp.blink"));
  assert.equal(report.status,"open");
  assert.deepEqual(rows,[]);
});

test("an input refinement that forces agreement cannot supply independent controls",async t=>{
  const fixed=arrival.replaceAll("number: Nat","number: Fixed").replace("type Badge","type Fixed = Nat where self == 4\ntype Badge");
  const {rows,lines}=await inspect(t,fixed);
  assert.deepEqual([rows,lines],[[],[]]);
});

test("a separate input guard leaves the comparison open even with a successful example",async t=>{
  const {report,rows,lines,evidence}=await inspect(t,arrival.replace(either,"e.guest && ("+either+")"));
  assert.equal(evidence.eventRules.rows[0].complete,true);
  assert.equal(report.status,"open");
  assert.deepEqual([rows,lines],[[],[]]);
});

test("a saved record comparison covers the entire four-field matrix",async t=>{
  const result=await inspect(t,source("gallery/packet/baseline.gamma"));
  const row=verify(result,Array.from({length:16},(_,i)=>i===15));
  for (const {inputs,calls} of row.runs) {
    const [{init},suggest,consent]=inputs;
    const {clip}=suggest.event.payload, e=consent.event.payload;
    const agreed=e.who===init.speaker && e.clip.start===clip.start && e.clip.stop===clip.stop && e.clip.named===clip.named;
    assert.deepEqual(calls.map(c=>c.kind),agreed?["Gallery.publish"]:[]);
  }
});

test("the renderer rejects incomplete, re-labelled and non-independent runs",async t=>{
  const {report,digest,file,run,evidence}=await inspect(t,transfer[0].source);
  assert.equal(checkedMatchContrasts(report,digest).length,1);
  assert.deepEqual(checkedMatchContrasts(report,"other"),[]);
  for (const edit of [
    r=>r.runs.pop(),r=>r.runs[1].inputs.at(-1).atMs++,r=>r.runs[1].inputs.at(-1).event.eventId+="!",
    r=>r.runs[1].inputs.at(-1).event.payload.van+="!",r=>r.runs[2].inputs[0].init.dock+="!",
    r=>r.runs[3].calls.pop(),r=>r.runs[1].calls[0].atMs++,r=>r.runs[3].calls[1].safeUntilMs=1,
    r=>r.accepted.push(1),r=>r.gate.op="<=",r=>r.proof.expected.pop(),r=>r.proof.subject="",r=>r.proof.digest+="!",
  ]) {
    const changed=structuredClone(report);
    delete changed.evidence;
    edit(changed.rows[0]);
    changed.evidence=hash(JSON.stringify(changed));
    assert.deepEqual(matchContrastLines(changed,digest),[]);
    assert.deepEqual(matchRuleLines(changed,digest),[]);
  }
  writeFileSync(file,arrival);
  assert.equal((await run()).status,"unverified");
  evidence.eventRules.rows[0].complete=false;
  assert.equal(await run(),undefined);
});

test("a caller input substitution invalidates even a matching exit and payload",async t=>{
  const {run,digest}=await inspect(t);
  const proto=SqliteGammaStore.prototype,dispatch=proto.dispatchEvent;
  let hit=false;
  t.mock.method(proto,"dispatchEvent",function(machine,id,event){
    if (event.kind==="Check") {
      hit=true;
      event={...event,payload:{...event.payload,guest:!event.payload.guest}};
    }
    return dispatch.call(this,machine,id,event);
  });
  const report=await run();
  assert.ok(hit);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(checkedMatchContrasts(report,digest),[]);
});

for (const drop of [false,true]) test((drop?"missing":"altered")+" adapter handoff invalidates the matrix",async t=>{
  const {run,digest}=await inspect(t);
  const proto=SqliteGammaStore.prototype,check=proto.checkHandoff;
  let hit=false;
  t.mock.method(proto,"checkHandoff",function(claim,...args){
    const live=check.call(this,claim,...args);
    if (claim.kind==="Lamp.blink") {
      hit=true;
      if (drop) return false;
      claim.payload.desk+="!";
    }
    return live;
  });
  const report=await run();
  assert.ok(hit);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(checkedMatchContrasts(report,digest),[]);
});

test("a single-program review distinguishes the queue rule from the handoffs",t=>{
  const {file,dir}=fixture(t,transfer.find(x=>x.id==="m03").source);
  const text=execFileSync(gamma,["review",file,"--out",join(dir,"out")],{encoding:"utf8",maxBuffer:16<<20});
  const report=JSON.parse(readFileSync(join(dir,"out/report.json")));
  for (const body of [text,decisionLines(report).join(" ")]) {
    const normalized=body.replace(/\s+/g," ");
    assert.match(normalized,/queues Fleet.hold exactly when now < saved.deadline and \(input.dock = start.dock or input.van = start.van\)/);
    assert.match(normalized,/just Scan.dock, just Scan.van or both produced the same Fleet.hold call/);
  }
  assert.match(brief(report),/queues Fleet.hold exactly when now < saved.deadline and \(dock = start.dock or van = start.van\)/);
  delete report.evidence.matchContrast;
  assert.doesNotMatch(brief(report),/queues Fleet.hold exactly when/);
});

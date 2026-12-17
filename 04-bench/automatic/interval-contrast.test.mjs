import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {delimiter,join} from "node:path";
import {test} from "node:test";
import {createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {sourceFacts} from "../../compiler/bin/model/induction.mjs";
import {checkedAlignedIntervals,checkedIntervalContrasts,intervalContrast} from "../../compiler/bin/model/interval-contrast.mjs";
import {intervalContrastLines,shortIntervalContrast} from "../../compiler/bin/model/interval-contrast-text.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {stripped} from "./bare.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const gallery=`
module Gallery
version 1
type Span { left_edge: Nat, right_edge: Nat }
type Pixel { level: Nat }
event { Paint { ink: Nat } }
states v1 { Empty terminal Swatch(Pixel) terminal Skipped }
machine Gallery(span: Span) {
  init() => enter Empty
  state Empty {
    on Paint(p) => {
      if p.ink < span.left_edge || p.ink > span.right_edge {
        enter Skipped
      } else {
        enter Swatch(Pixel { level: p.ink })
      }
    }
  }
}
`;
const archive=`
module Archive
version 1
type Window { from_page: Nat, to_page: Nat }
type Size { available: Nat }
external Index {
  send readonly size(id: String, timeout: Duration) -> Count(Size) | TimedOut
}
states v1 { Reading terminal Stored(Nat) terminal Absent }
fn cap(x: Nat, y: Nat) -> Nat { if x <= y { x } else { y } }
machine Archive(id: String, request: Window) uses Index {
  init() => {
    if request.from_page > request.to_page {
      enter Absent
    } else {
      send Index.size(id, timeout: 4s)
      enter Reading
    }
  }
  state Reading {
    on Index.size::TimedOut => enter Absent
    on Index.size::Count(reply) => {
      let end = cap(reply.available, request.to_page)
      if end <= request.from_page { enter Absent }
      else { enter Stored(end) }
    }
  }
}
`;

async function inspect(t,source,expected) {
  const {dir,file}=fixture(t,source);
  const currentInduction=sourceFacts(gamma,file), {digest}=currentInduction;
  assert.equal(currentInduction.status,"proved",currentInduction.error);
  const evidence={currentInduction,eventRules:await eventRules(gamma,file,digest),
    remoteRules:await remoteRules(gamma,file,digest)};
  const run=out=>intervalContrast(gamma,file,digest,evidence,out);
  const report=JSON.parse(JSON.stringify(await run(dir)??null));
  assert.equal(report?.status,expected,report?.error??report?.gaps.join(", "));
  const rows=checkedIntervalContrasts(report,digest), aligned=checkedAlignedIntervals(report,digest);
  const lines=intervalContrastLines(report,digest);
  assert.equal(rows.length,expected==="sampled"?1:0);
  assert.equal(aligned.length,expected==="proved"?1:0);
  assert.equal(lines.length,rows.length);
  for (const row of rows) rerunProof(row,dir,["sat","sat","unsat"]);
  for (const row of aligned) rerunProof(row,dir,["unsat","sat","unsat"]);
  return {file,dir,digest,evidence,report,run,rows,aligned,lines};
}

test("a valid but empty interval may be an intentional late refusal",async t=>{
  const a=await inspect(t,gallery,"sampled"), [r]=a.rows;
  const {leftEdge,rightEdge}=r.blocked.inputs[0].init.span;
  assert.equal(leftEdge,rightEdge+1);
  assert.deepEqual(r.reached.inputs[0].init.span,{leftEdge:rightEdge,rightEdge});
  assert.deepEqual(r.reached.inputs.slice(1),r.blocked.inputs.slice(1));
  assert.deepEqual(r.reached.states.at(-1),{tag:"Swatch",value:{level:rightEdge}});
  assert.deepEqual(r.blocked.states,[{tag:"Empty"},{tag:"Skipped"}]);
  assert.match(a.lines[0],/span.left_edge ≤ saved.level ≤ span.right_edge/);
  assert.match(shortIntervalContrast(a.report,a.digest),/Empty.*No such fresh start can reach Swatch/);
  assert.doesNotMatch(a.lines[0],/bug|should|mistake|guarantee/i);
});

test("strict upper and two strict endpoints exclude equal and adjacent integers",async t=>{
  const upper=gallery.replace("p.ink > ","p.ink >= ");
  for (const [source,gap] of [[upper,0],[upper.replace("p.ink < ","p.ink <= "),1]]) {
    const {rows:[r]}=await inspect(t,source,"sampled");
    const {leftEdge,rightEdge}=r.blocked.inputs[0].init.span;
    assert.equal(rightEdge-leftEdge,gap);
    const inside=r.reached.inputs[0].init.span;
    assert.equal(inside.rightEdge-inside.leftEdge,gap+1);
    assert.equal(r.reached.states.at(-1).value.level,inside.rightEdge-1);
  }
});

test("a restricted left argument can require varying the right one",async t=>{
  const signed=gallery.replaceAll("Nat","Int").replace("init() => enter Empty",
    "init() => { if span.left_edge > -5 { enter Skipped } else { enter Empty } }");
  const {rows:[r]}=await inspect(t,signed,"sampled");
  assert.equal(r.key,"start.span.right_edge");
  const {leftEdge,rightEdge}=r.blocked.inputs[0].init.span;
  assert.ok(rightEdge<leftEdge && leftEdge<=-5);
});

test("aligned starts prove only endpoint order and retain a real reachable example",async t=>{
  for (const source of [archive.replace("end <=","end <"),archive.replace("from_page >","from_page >=")]) {
    const {aligned:[row],report,digest}=await inspect(t,source,"proved");
    assert.deepEqual(row.reached.states.map(s=>s.tag),["Reading","Stored"]);
    assert.equal(shortIntervalContrast(report,digest),undefined);
    row.reached.inputs[0].init.request.fromPage++;
    assert.deepEqual(checkedAlignedIntervals(report,digest),[]);
  }
});

test("a second entry and a missing upper bound prevent a universal exclusion",async t=>{
  const bypass=gallery.replace("event { Paint","event { Force Paint")
    .replace("on Paint","on Force => enter Swatch(Pixel { level: 0 })\n    on Paint");
  for (const source of [bypass,gallery.replace(" || p.ink > span.right_edge","")]) {
    await inspect(t,source,undefined);
  }
});

// A separate driver fixes the inputs, adapter return and expectation
// independently of the solver and the generated example search.
test("a normal worker checks exact equality and one step on either side",async t=>{
  const {file,rows:[r],lines}=await inspect(t,archive,"sampled");
  assert.match(lines[0],/request.from_page < saved ≤ request.to_page/);
  assert.deepEqual(r.reached.calls,r.blocked.calls);
  assert.equal(r.blocked.requests[0].status,"Settled");
  const {bindings:{archiveMachine}}=await compile(gamma,file);
  for (const fromPage of [17,18,19]) {
    const store=new SqliteGammaStore({dbPath:":memory:",bootId:"first",nowMs:()=>42});
    const calls=[];
    try {
      const worker=createRunner(archiveMachine,store,{execSend(c){
        calls.push(c.payload);
        return {tag:"Count",value:{available:27}};
      }});
      const request={fromPage,toPage:18};
      worker.create("book",{id:"copy",request});
      assert.equal(worker.getState("book").state.tag,fromPage<=18?"Reading":"Absent");
      await worker.pump("book");
      assert.deepEqual(calls,fromPage<=18?[{id:"copy"}]:[]);
      assert.deepEqual(store.getContext("book").request,request);
      assert.deepEqual(worker.getState("book").state,fromPage===17?{tag:"Stored",value:18}:{tag:"Absent"});
    } finally {store.close();}
  }
});

test("a helper, rounding, two reads and downstream state transfers keep the distinction",async t=>{
  const source=stripped("04-bench/auto-holdout/supply/app.gamma");
  const variants=[source.replace("destination || order.minimum","destination && order.minimum"),
    source.replace("units < order.minimum","units <= order.minimum")];
  for (const [i,program] of variants.entries()) {
    const {rows:[r]}=await inspect(t,program,"sampled");
    const {minimum,maximum,origin,destination}=r.blocked.inputs[0].init.order;
    assert.notEqual(origin,destination);
    assert.equal(minimum,maximum+(i===0?1:0));
    assert.equal(r.reached.inputs[0].init.order.minimum,minimum-1);
    assert.equal(r.reached.states.at(-1).value.move.units,maximum);
    assert.deepEqual(r.blocked.states.map(s=>s.tag),["Counting","Measuring","Stopped"]);
    assert.deepEqual(r.reached.calls,r.blocked.calls);
    assert.deepEqual(r.reached.calls.map(c=>c.kind),["Pool.stock","Pool.space"]);
    assert.ok(r.states.some(s=>s.tag==="Done"));
  }
});

test("edited proofs, examples, suggested facts and changed builds confer no result",async t=>{
  const {report,run,evidence,file,digest}=await inspect(t,gallery,"sampled");
  assert.deepEqual(checkedIntervalContrasts(report,"other"),[]);
  for (const edit of [
    r=>r.blocked.inputs[0].init.span.leftEdge--,
    r=>r.reached.states.at(-1).value.level++,
    r=>r.proof.expected.pop()
  ]) {
    const copy=structuredClone(report);
    edit(copy.rows[0]);
    assert.deepEqual(intervalContrastLines(copy,digest),[]);
  }
  const lower=evidence.currentInduction.states.find(s=>s.tag==="Swatch").facts.find(f=>f.op===">=");
  lower.op=">";
  const forged=await run();
  assert.equal(forged.status,"unverified");
  assert.match(forged.error,/induction/);
  lower.op=">=";
  evidence.eventRules.rows[0].examples[0].inputs[0].atMs++;
  assert.equal((await run()).status,"open");
  writeFileSync(file,gallery.replace("p.ink < ","p.ink <= "));
  assert.equal((await run()).status,"unverified");
});

test("an incomplete solver cannot certify a pair and SQLite can refute a false start exclusion",async t=>{
  const {dir,run,digest}=await inspect(t,gallery,"sampled"), original=process.env.PATH;
  try {
    process.env.PATH=dir+delimiter+original;
    for (const [answers,status] of [["sat sat unknown","unverified"],["sat sat","unverified"],
        ["unsat sat unsat","disagreement"]]) {
      writeFileSync(join(dir,"z3"),"#!/bin/sh\ncat >/dev/null\nprintf '%s\\n' "+answers+"\n",{mode:0o755});
      const result=await run();
      assert.equal(result.status,status,result.error);
      assert.deepEqual(checkedIntervalContrasts(result,digest),[]);
      assert.deepEqual(checkedAlignedIntervals(result,digest),[]);
    }
  } finally {process.env.PATH=original;}
});

test("a changed host reply invalidates the comparison",async t=>{
  const {run,digest}=await inspect(t,archive,"sampled");
  const proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  let hit=false;
  t.mock.method(proto,"dispatchEvent",function(machine,id,event){
    if (event.kind==="Index.size::Count") {
      hit=true;
      event={...event,payload:{available:0}};
    }
    return dispatch.call(this,machine,id,event);
  });
  const report=await run();
  assert.ok(hit);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(intervalContrastLines(report,digest),[]);
});

for (const [label,method,sql] of [
  ["context","createInstance","UPDATE envelopes SET context_json=json_set(context_json,'$.request.fromPage',-1)"],
  ["claim body","createInstance","UPDATE outbox SET payload_json='{}'"],
  ["final value","dispatchEvent","UPDATE envelopes SET state_json=json_set(state_json,'$.value',13)"]
]) test("changed SQLite "+label+" invalidates the comparison",async t=>{
  const {run,digest}=await inspect(t,archive,"sampled");
  const proto=SqliteGammaStore.prototype, original=proto[method];
  let changed=0;
  t.mock.method(proto,method,function(...args){
    const result=original.apply(this,args);
    changed+=this.db.prepare(sql).run().changes;
    return result;
  });
  const report=await run();
  assert.ok(changed);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(intervalContrastLines(report,digest),[]);
});

test("the ordinary review distinguishes launch acceptance and impossible later states", t=>{
  const {file,dir}=fixture(t,gallery), out=join(dir,"audit");
  const full=execFileSync(gamma,["review",file,"--out",out],{encoding:"utf8",timeout:180000});
  const r=JSON.parse(readFileSync(join(out,"report.json")));
  const {intervalContrast:report,currentInduction:{digest}}=r.evidence;
  const [line]=intervalContrastLines(report,digest), summary=shortIntervalContrast(report,digest);
  assert.equal(r.status,"analyzed");
  assert(line && summary);
  assert(full.includes(line));
  assert(decisionLines(r).join(" ").replace(/\s+/g," ").includes(line));
  assert(brief(r).includes(summary),brief(r));
  const [row]=report.rows;
  rerunProof(row,join(out,"current"),["sat","sat","unsat"]);
  row.proof.digest="stale";
  assert(!brief(r).includes(summary));
  assert(!decisionLines(r).join(" ").replace(/\s+/g," ").includes(line));
});

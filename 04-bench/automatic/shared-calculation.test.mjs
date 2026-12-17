import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {branches} from "../../compiler/bin/model/decision-rows.mjs";
import {countEvents} from "../../compiler/bin/model/event-coverage.mjs";
import {eventRules,checkedRules} from "../../compiler/bin/model/event-replay.mjs";
import {eventRule,proveCases} from "../../compiler/bin/model/event-rules.mjs";
import {eventRuleLines} from "../../compiler/bin/model/event-rule-text.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {calculationMatches,equationText} from "../../compiler/bin/model/shared-calculation.mjs";
import {programs} from "../exp13-radio/edits.mjs";
import {expected} from "../exp13-radio/oracle.mjs";
import {bandMatches,bandLine} from "../../compiler/bin/model/result-bands.mjs";
import {applyEdit,edits} from "../exp14-split/edits.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const radio=readFileSync(new URL("../exp13-radio/original.gamma",import.meta.url),"utf8");

async function open(t,source,event) {
  const {file,dir}=fixture(t,source);
  const plan=inductionPlan(gamma,file,undefined,{events:true}), p=await enforcedProgram(gamma,file);
  const h=plan.handlers.find(h=>h.event===event);
  const report=JSON.parse(JSON.stringify(await eventRules(gamma,file,plan.digest,dir,{direct:h.routes.length===1})));
  const row=checkedRules(report,plan.digest,{direct:true}).find(r=>r.event===event);
  assert.ok(row,report.error??JSON.stringify(report.rows.map(r=>r.reason)));
  const coverage=countEvents(plan,p,{eventRules:report}).rows.find(r=>r.event===event);
  const cell=row.claim.cells.find(c=>c.terminal);
  return {dir,file,plan,h,row,cell,report,coverage};
}

test("all radio edits have a checked calculation and a real publication",async t=>{
  for (const {id,source} of programs(radio)) {
    const {dir,row,cell,coverage,report,plan}=await open(t,source,"Publish");
    assert.equal(coverage.status,"complete",id);
    rerunProof(row,dir,["sat","sat","sat","sat","unsat"]);
    assert.deepEqual(new Set(cell.outcomes.values),new Set(["Short","Long","Ready"]));
    const {equations,split,bands}=cell;
    const edge=id==="m07"?-1:0;
    assert.deepEqual(bands,{field:"saved.drift",intervals:[
      {lo:null,hi:edge-1,value:"Short"},{lo:edge,hi:0,value:"Ready"},{lo:1,hi:null,value:"Long"},
    ]},id);
    for (let drift=-15;drift<=15;drift++) {
      const status=drift<edge?"Short":drift>0?"Long":"Ready";
      assert.ok(bandMatches(cell,{drift,status}));
      assert.ok(!bandMatches(cell,{drift,status:status==="Ready"?"Long":"Ready"}));
    }
    if (id==="m07") {
      assert.equal(row.examples.find(x=>x.state.value.status==="Ready").state.value.drift,-1);
      assert.match(bandLine(cell),/-1 to 0 → "Ready"/);
    }
    if (id==="m06") assert.equal(split,undefined);
    else {
      assert.equal(split.order,id==="m12"?"first":"balanced-first",id);
      assert.deepEqual(split.remainder,id==="m01"?undefined:{field:"saved.drift",sign:1});
      assert.ok(split.capacity);
    }
    assert.equal(equations.lets.length,8,id);
    assert.equal(equations.outputs.length,4,id);
    const text=equationText(equations).join("\n");
    assert.ok(text.length<800 && branches("Publish",row.claim).join("\n").includes("next.status = "));
    if (id==="m01") assert.match(text,/raw − first\) − first/);
    if (id==="m06") assert.doesNotMatch(text,/overlap − right/);
    if (id==="m07") assert.match(text,/if drift < -1/);
    if (id==="m11") assert.match(text,/saved.closer.outro/);
    if (id==="m14") assert.match(text,/saved.opener.seconds − 2/);
    const runs=row.examples.filter(x=>x.index===cell.index);
    const comparisons=runs.filter(e=>e.comparison);
    assert.equal(!!comparisons.length,["m01","m06"].includes(id),id);
    for (const {inputs,prior,views,comparison:v} of comparisons) {
      const {opener,feature,closer}=prior.value;
      const {first,second,drift}=views.v1;
      if (id==="m01") {
        const want=opener.seconds+feature.seconds+closer.seconds-inputs[0].init.slot-first-second;
        assert.notEqual(drift,want);
        assert.deepEqual([v.field,v.actual,v.expected],["saved.drift",String(drift),String(want)]);
      } else {
        const bound=Math.min(feature.outro,closer.intro);
        assert.ok(second>bound);
        assert.deepEqual([v.fields,v.actual,v.bound],[["saved.second"],String(second),String(bound)]);
      }
    }
    if (comparisons.length) {
      const message=eventRuleLines(report,plan.digest).join("\n");
      assert.match(message,id==="m01"?/Compare with target − total/:/above min\(saved.feature.outro, saved.closer.intro\)/);
    }
    assert.equal(runs.length,3,id);
    assert.deepEqual(new Set(runs.map(e=>e.state.value.status)),new Set(cell.outcomes.values));
    for (const e of runs) assert.equal(e.state.value.status,e.target.outcome.value);
    if (id==="original") {
      const {first,second,drift}=runs.find(e=>e.state.value.status==="Ready").state.value;
      assert.ok(first>0 && second>0 && first!==second && !drift);
    }
    for (const {inputs,state,views} of runs) {
      assert.equal(state.tag,"Published");
      assert.deepEqual(views.v1,state.value);
      if (["original","m05","m10","m13","m15"].includes(id)) {
        const history=inputs.slice(1).map(({event:{kind,payload}})=>kind==="Publish" ?
          {publish:payload} : {position:kind.slice(3).toLowerCase(),...payload.sheet});
        assert.deepEqual(views.v1,expected(inputs[0].init.slot,history));
      }
    }
  }
});

test("the final query rechecks every name, safe intermediate, output and text choice",async t=>{
  const {row,h,plan,report,file}=await open(t,radio,"Publish");
  const local=(q,k)=>q.lets.find(x=>x.name===k);
  const output=(q,k)=>q.outputs.find(x=>x.field==="saved."+k);
  for (const edit of [
    q=>q.outputs.pop(),
    q=>q.outputs.push({...q.outputs[0]}),
    q=>q.lets.pop(),
    q=>q.lets.reverse(),
    q=>local(q,"raw").name="saved",
    q=>local(q,"raw").term=local(q,"drift").term,
    q=>local(q,"raw").formula=["ref","raw"],
    q=>local(q,"capacity").formula=["ref","left"],
    q=>output(q,"drift").formula=["ref","first"],
    q=>output(q,"status").formula[2]="Ready",
    q=>output(q,"status").formula[2]=0,
    q=>output(q,"status").formula[1][2]=-1,
    q=>output(q,"first").formula=["-",["+",Number.MAX_SAFE_INTEGER,["ref","first"]],Number.MAX_SAFE_INTEGER],
    q=>output(q,"second").formula=["/",["ref","second"],0],
  ]) {
    const cells=structuredClone(row.claim.cells);
    edit(cells.find(c=>c.terminal).equations);
    assert.throws(()=>proveCases(plan,h,cells),undefined,String(edit));
  }
  for (const edit of [
    x=>x.values.pop(),
    x=>x.values.push(x.values[0]),
    x=>x.field="saved.first",
  ]) {
    const cells=structuredClone(row.claim.cells);
    edit(cells.find(c=>c.terminal).outcomes);
    assert.throws(()=>proveCases(plan,h,cells));
  }
  for (const edit of [
    x=>x.intervals.pop(),
    x=>x.intervals[0].hi=0,
    x=>{x.intervals[0].hi=-2; x.intervals[1].lo=-1;},
    x=>x.intervals.reverse(),
    x=>x.field="saved.first",
    x=>x.intervals[1].hi=0.5,
    x=>x.intervals[1].value="Else",
  ]) {
    const cells=structuredClone(row.claim.cells);
    edit(cells.find(c=>c.terminal).bands);
    assert.throws(()=>proveCases(plan,h,cells),undefined,String(edit));
  }
  const changed=structuredClone(report);
  changed.rows[0].claim.cells.find(c=>c.terminal).equations.lets[0].formula=1;
  assert.ok(!checkedRules(changed,plan.digest).some(x=>x.event==="Publish"));
  const noNames=structuredClone(h);
  noNames.names={};
  const {claim}=eventRule(plan,await enforcedProgram(gamma,file),noNames);
  assert.equal(claim.cells.find(c=>c.terminal).unknown.length,4);
});

test("a changed stored answer invalidates the published calculation",async t=>{
  const {file}=fixture(t,radio), {digest}=inductionPlan(gamma,file);
  const proto=SqliteGammaStore.prototype, persist=proto.persistTransitionInTx;
  let writes=0;
  t.mock.method(proto,"persistTransitionInTx",function(...args) {
    persist.apply(this,args);
    writes+=this.db.prepare("UPDATE envelopes SET state_json=json_set(state_json,'$.value.second',-10) "+
      "WHERE json_extract(state_json,'$.tag')='Published'").run().changes;
  });
  const report=await eventRules(gamma,file,digest,undefined,{direct:true});
  assert.ok(writes);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(checkedRules(report,digest,{direct:true}),[]);
});

// Repeated doublings would expand past the ordinary expression limit.
// Source names are allowed to shadow each other in different scopes.
const packing=`module Packs
version 1
type Cases = Nat where self <= 3000
type Label { pieces: Int, size: String }
fn count(n: Cases) -> Label {
  let a = n + n
  let b = a + a
  let c = b + b
  let d = c + c
  let e = d + d
  let f = e + e
  let g = f + f
  let total = g + g
  Label { pieces: total, size: if total < 256 { "empty" } else { "full" } }
}
event { Pack(Cases) }
states v1 { Waiting terminal Packed(Label) }
machine Packing {
  init() => enter Waiting
  state Waiting { on Pack(n) => enter Packed(count(n)) }
}`;

test("repeated arithmetic stays linear in depth and cannot conceal a possible overflow",async t=>{
  const {cell,coverage,h,plan,file}=await open(t,packing,"Pack");
  assert.equal(coverage.status,"complete");
  assert.equal(cell.equations.lets.length,8);
  assert.deepEqual(cell.outcomes.values,["empty","full"]);
  assert.deepEqual(cell.bands,{field:"saved.pieces",intervals:[
    {lo:0,hi:0,value:"empty"},{lo:256,hi:null,value:"full"},
  ]});
  assert.equal(coverage.examples,2);
  for (const n of [0,1,2,120,2999,3000]) {
    const result={pieces:n*256,size:n?"full":"empty"};
    assert.ok(calculationMatches(cell.equations,{input:n},result));
    assert.ok(!calculationMatches(cell.equations,{input:n},{...result,pieces:n*256+1}));
  }
  const renamed=structuredClone(h);
  for (const k of Object.keys(renamed.names)) renamed.names[k]="part";
  const {claim}=eventRule(plan,await enforcedProgram(gamma,file),renamed);
  assert.equal(new Set(claim.cells[0].equations.lets.map(x=>x.name)).size,8);
  const unsafe=packing.replace("Nat where self <= 3000","Nat");
  const {file:other}=fixture(t,unsafe);
  const check=inductionPlan(gamma,other,undefined,{events:true}), run=await enforcedProgram(gamma,other);
  const incomplete=eventRule(check,run,check.handlers.find(x=>x.event==="Pack")).claim.cells[0];
  assert.ok(!incomplete.equations && incomplete.unknown.includes("saved.pieces"));
});

test("a locally feasible label can still be unreachable from the actual opening",async t=>{
  const saved=packing.replace("Waiting terminal","Waiting(Cases) terminal")
    .replace("enter Waiting","enter Waiting(0)").replace("state Waiting {","state Waiting(last) {")
    .replace("Packed(count(n))","Packed(count(last))");
  const {row,report,coverage,plan,dir}=await open(t,saved,"Pack");
  assert.equal(coverage.status,"partial");
  assert.equal(row.targets,2);
  assert.equal(row.examples.length,1);
  assert.equal(row.examples[0].state.value.size,"empty");
  rerunProof(row,dir,["sat","sat","unsat"]);
  const text=eventRuleLines(report,plan.digest).join("\n");
  assert.match(text,/next.size = "empty" · SQLite/);
  assert.match(text,/next.size = "full" · no committed example found/);
});

test("share long proven outputs when the shorter equations still explain both labels",async t=>{
  const source=readFileSync(new URL("../exp14-split/workshop.gamma",import.meta.url),"utf8");
  for (const edit of [undefined,...edits]) {
    const {row,cell,dir,coverage,h,plan,file,report}=await open(t,edit?applyEdit(source,edit):source,"Seat");
    assert.equal(coverage.status,"complete");
    assert.deepEqual(new Set(row.examples.map(e=>e.state.value.status)),new Set(["Seated","Waitlist"]));
    assert.equal(cell.equations.lets.length,7);
    const id=edit?.[0];
    const edge=id==="hide-one"?1:0;
    assert.deepEqual(cell.bands,{field:"saved.waiting",intervals:[
      {lo:0,hi:edge,value:"Seated"},{lo:edge+1,hi:null,value:"Waitlist"},
    ]},id);
    if (id==="hide-one") assert.equal(row.examples.find(e=>e.state.value.status==="Seated").state.value.waiting,1);
    const differences=row.examples.filter(x=>x.comparison);
    assert.equal(!!differences.length,["miscount","drop-overflow"].includes(id),id);
    for (const e of differences) {
      const {actual,expected,bound}=e.comparison;
      const {waiting,window,aisle}=e.views.v1;
      if (id==="miscount") {
        const want=e.inputs.at(-1).event.payload.signups-window-aisle;
        assert.notEqual(want,waiting);
        assert.deepEqual([actual,expected],[String(waiting),String(want)]);
      } else {
        const limit=e.inputs[0].init.aisleSeats;
        assert.ok(aisle>limit);
        assert.deepEqual([actual,bound],[String(aisle),String(limit)]);
      }
    }
    if (differences.length) {
      const original=differences[0].comparison.actual;
      differences[0].comparison.actual="changed";
      assert.ok(!checkedRules(report,plan.digest,{direct:true}).includes(row));
      differences[0].comparison.actual=original;
    }
    if (id==="drop-overflow") assert.equal(cell.split,undefined);
    else {
      const {order,remainder,target,capacity}=cell.split;
      assert.deepEqual(target,["field","input.signups","number"]);
      assert.equal(order,id==="aisle-first"?"balanced-second":"balanced-first");
      assert.deepEqual(remainder,id==="miscount"?undefined:{field:"saved.waiting",sign:1});
      if (id==="ignore-kits") assert.equal(capacity,undefined);
      else if (id==="spare-kit") assert.equal(capacity[0],"ite");
      else assert.deepEqual(capacity,["field","start.kits","number"]);
    }
    assert.equal(cell.equations.outputs.length,4);
    assert.equal(cell.values.length,0);
    rerunProof(row,dir,["sat","sat","unsat"]);
    const lines=branches("Seat",row.claim);
    assert.ok(lines.every(line=>line.length<=118));
    if (!edit) {
      const inline=eventRule(plan,await enforcedProgram(gamma,file),{...h,names:{}});
      const version=inline.claim.cells[0];
      assert.equal(version.values.length,4);
      assert.equal(version.unknown.length,0);
      assert.ok(lines.join("\n").length<branches("Seat",inline.claim).join("\n").length);
    }
  }
});

test("a label recurring in separated ranges cannot be printed as one interval",async t=>{
  const code=packing.replace("total < 256","total == 256");
  const {row,cell,dir}=await open(t,code,"Pack");
  assert.ok(cell.outcomes);
  assert.equal(cell.bands,undefined);
  rerunProof(row,dir,["sat","sat","unsat"]);
});

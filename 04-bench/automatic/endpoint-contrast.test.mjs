import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {endpointContrastLines} from "../../compiler/bin/model/endpoint-contrast.mjs";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {checkedEndpoints,endpointContrast} from "../../compiler/bin/model/endpoint-contrast.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {sourceFacts} from "../../compiler/bin/model/induction.mjs";
import {startRules} from "../../compiler/bin/model/start-replay.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

// A shop can print six-page samples even for a shorter selected
// range. The first page determines eligibility, the last can be a
// hint. The example is meaningful under either policy.
const paper=`
module Paper
version 1
type Range { first_page: Nat, last_page: Nat }
event { Print { count: Nat } }
external Press {
  send bind(pages: Nat, timeout: Duration) -> Bound | TimedOut | UncertainCrash
}
states v1 { Ready Working terminal End }
machine Paper(r: Range) uses Press {
  init() => {
    if r.first_page > r.last_page { enter End }
    else { enter Ready }
  }
  state Ready {
    on Print(p) => {
      if p.count != 6 || p.count <= r.first_page { enter End }
      else {
        send Press.bind(p.count, timeout: 4s)
        enter Working
      }
    }
  }
  state Working {
    ignore Print
    on Press.bind::{Bound | TimedOut | UncertainCrash} => enter End
  }
}
`;

async function inspect(t,source=paper) {
  const {file}=fixture(t,source);
  const currentInduction=sourceFacts(gamma,file),{digest}=currentInduction;
  assert.equal(currentInduction.status,"proved",currentInduction.error);
  const evidence={currentInduction,eventRules:await eventRules(gamma,file,digest),
    startRules:await startRules(gamma,file,digest)};
  assert.equal(evidence.eventRules.status,"analyzed",evidence.eventRules.error);
  assert.equal(evidence.startRules.status,"proved",evidence.startRules.error);
  const run=()=>endpointContrast(gamma,file,digest,evidence);
  const report=JSON.parse(JSON.stringify(await run()??null));
  const rows=checkedEndpoints(report,digest);
  return {file,digest,evidence,run,report,rows};
}

for (const [name,source,key,n] of [
  ["upper",paper,"lastPage",5],
  ["lower",paper.replace("p.count <= r.first_page","p.count >= r.last_page"),"firstPage",7]
]) test("cross the "+name+" endpoint without presuming a business rule",async t=>{
  const {report,rows}=await inspect(t,source);
  assert.equal(report?.status,"sampled",report?.error);
  assert.equal(rows.length,1);
  const [{at,beyond,stopped}]=rows;
  assert.equal(at.inputs[0].init.r[key],6);
  assert.equal(beyond.inputs[0].init.r[key],n);
  assert.deepEqual(at.inputs.slice(1),beyond.inputs.slice(1));
  assert.deepEqual(at.calls,beyond.calls);
  assert.deepEqual(at.calls.map(c=>[c.kind,c.payload]),[["Press.bind",{pages:6}]]);
  assert.deepEqual(stopped.calls,[]);
  assert.equal(stopped.state.tag,"End");
  assert.ok(stopped.inputs[0].init.r.firstPage>stopped.inputs[0].init.r.lastPage);
});

test("an ordered start alone supplies no relation to the write",async t=>{
  const {report}=await inspect(t,paper.replace(" || p.count <= r.first_page",""));
  assert.equal(report,null);
});

test("both endpoints enforced leave no crossing example",async t=>{
  const {rows,report}=await inspect(t,paper.replace("p.count <= r.first_page",
    "p.count < r.first_page || p.count > r.last_page"));
  assert.equal(report?.status,"open",report?.error);
  assert.deepEqual(rows,[]);
});

test("changing another field of the write prevents a matched comparison",async t=>{
  const {rows,report}=await inspect(t,paper.replace("pages: Nat","pages: Nat, hint: Nat")
    .replace("Press.bind(p.count, timeout","Press.bind(p.count, r.last_page, timeout"));
  assert.equal(report?.status,"open",report?.error);
  assert.deepEqual(rows,[]);
});

test("stale reports, source changes and edits to a committed call yield no example",async t=>{
  const {file,digest,report,run,rows}=await inspect(t);
  assert.equal(rows.length,1);
  assert.deepEqual(checkedEndpoints(report,"changed"),[]);
  rows[0].beyond.calls[0].payload.pages=5;
  assert.deepEqual(checkedEndpoints(report,digest),[]);
  writeFileSync(file,paper.replace("4s","5s"));
  assert.equal((await run()).status,"unverified");
});

test("a different caller payload at the generated handler invalidates the example",async t=>{
  const {run,digest,rows}=await inspect(t,paper.replace("count: Nat","count: Nat, note: String"));
  assert.equal(rows.length,1);
  const proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  let changed=false;
  t.mock.method(proto,"dispatchEvent",function(machine,id,event){
    if (event.kind==="Print") {
      changed=true;
      event={...event,payload:{...event.payload,note:event.payload.note+"!"}};
    }
    return dispatch.call(this,machine,id,event);
  });
  const report=await run();
  assert.ok(changed);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(checkedEndpoints(report,digest),[]);
});

test("an intentional review threshold changes the saved flag while the same job is printed",async t=>{
  const source=paper.replace("Ready Working terminal","Ready Working(Bool) terminal")
    .replace("enter Working","enter Working(p.count > r.last_page)")
    .replace("state Working","state Working(review)");
  const {report,rows}=await inspect(t,source);
  assert.equal(report?.status,"sampled",report?.error);
  assert.equal(rows.length,1);
  assert.deepEqual(rows[0].at.calls,rows[0].beyond.calls);
  assert.equal(rows[0].at.state.value,false);
  assert.equal(rows[0].beyond.state.value,true);
});

test("a queued write without the adapter handoff cannot support the comparison",async t=>{
  const {run,digest,rows}=await inspect(t);
  assert.equal(rows.length,1);
  const block=t.mock.method(SqliteGammaStore.prototype,"checkHandoff",()=>false);
  const report=await run();
  assert.ok(block.mock.callCount());
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(checkedEndpoints(report,digest),[]);
});

test("ordinary review prints only a replayed endpoint example with its control",t=>{
  const {file}=fixture(t,paper), out=file+".audit";
  const full=execFileSync(gamma,["review",file,"--out",out],{encoding:"utf8",timeout:180000});
  const r=JSON.parse(readFileSync(out+"/report.json"));
  assert.equal(r.status,"analyzed");
  const {endpointContrast:report,currentInduction:{digest}}=r.evidence;
  const [line]=endpointContrastLines(report,digest);
  const view=()=>decisionLines(r).join(" ").replace(/\s+/g," ");
  assert.match(line,/Press.bind.pages was 6.*last_page = 6.*last_page = 5.*finished at launch/);
  assert.doesNotMatch(line,/wrong|should|always|mistake|never/);
  assert(view().includes(line));
  assert(full.includes(line));
  report.rows[0].beyond.inputs[0].init.r.lastPage=4;
  assert(!view().includes(line));
});

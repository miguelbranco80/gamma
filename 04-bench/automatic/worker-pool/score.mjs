// Score only after review. The compiler receives one source path at a time.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {programs} from "./variants.mjs";
import {expected,failures} from "./key/expected.mjs";
import {histories} from "./key/histories.mjs";

const root=process.argv[2];
assert.ok(root,"Supply the directory containing the seven saved brief reports");
const proved=new Set(),examples=new Set(),other=new Set();
const counts={checks:0,solverAnswers:0,histories:0};
const compare={"=":(x,y)=>x===y,distinct:(x,y)=>x!==y,">=":(x,y)=>x>=y,"<":(x,y)=>x<y};
const matches=(rule,value,refs)=>(rule.sufficient??rule.conditions).every(t=>
  t.field==="input" && compare[t.op](value,refs[t.source]));

// Test the printed equation and its scope against independent commands,
// including skipped sends, refusals and replies from a stale cache.
function crossCheck(name,{operation,sent,choice,rows}) {
  assert.equal(operation,"Controller.resize");
  assert.equal(sent,"sent.workers");
  assert.deepEqual(choice,{event:"Retarget",input:"input.workers",key:null,start:"start.requested"});
  assert.ok(rows.every(r=>r.possible && r.unique));
  const [queue,...answers]=rows;
  const receipt=answers.find(r=>r.terminal==="Recorded");
  const terms=receipt.sufficient??receipt.conditions;
  const source=queue.sources[0]?.source;
  const relation=queue.relations?.[0]??{};
  assert.deepEqual(queue.from,["Counting"]);
  assert.deepEqual(receipt.from,["Applying"]);
  assert.equal(queue.event,"Controller.occupancy::Busy");
  assert.equal(receipt.event,"Controller.resize::Accepted");
  for (const [i,[start,updates,busy,stale]] of histories.entries()) {
    const [sent,status]=expected(name,i),latest=updates.at(-1)??start;
    if (queue.exact) assert.equal(matches(queue,busy,{latest,start}),sent!==null);
    if (sent===null) continue;
    if (source==="max") assert.equal(sent,Math.max(latest,busy));
    if (source==="latest") assert.equal(sent,latest);
    if (relation.atLeastLatest) assert.ok(sent>=latest);
    if (relation.atLeastReply) assert.ok(sent>=busy);
    if (relation.oneOf) assert.ok(sent===latest || sent===busy);
    if (sent>=busy && receipt.exact)
      assert.equal(matches(receipt,stale??sent,{sent,latest,start}),status==="Recorded");
  }
  const credit=test=>{
    assert.ok(!failures[name].includes(test),name+" contradicts "+test);
    proved.add(name+"."+test);
  };
  if (queue.exact && !(queue.sufficient??queue.conditions).length) credit("queue");
  if (source==="max" || source==="latest" || relation.atLeastLatest) credit("latest");
  if (source==="max" || relation.atLeastReply) credit("busy");
  if (source==="max" || source==="latest" || relation.oneOf) credit("source");
  if (receipt.exact && terms.length===1 && terms[0].op==="=" && terms[0].source==="sent") credit("receipt");
}

function sample(name,group,inputs,command,view) {
  const [{init},...steps]=inputs;
  const i=steps.findIndex(s=>s.event?.kind==="Controller.occupancy::Busy");
  if (i<0) return;
  const changes=steps.slice(0,i).filter(s=>s.event?.kind==="Retarget");
  const latest=changes.at(-1)?.event.payload.workers??init.requested;
  const busy=steps[i].event.payload;
  const answer=steps.find(s=>s.event?.kind==="Controller.resize::Accepted")?.event;
  function mark(test) {
    assert.ok(failures[name].includes(test),name+" unexpected "+test);
    group.add(name+"."+test);
  }
  if (!command) return mark("queue");
  assert.equal(command.payload.pool,init.pool);
  const sent=command.payload.workers;
  if (sent<latest) mark("latest");
  if (sent<busy) mark("busy");
  if (sent!==latest && sent!==busy) mark("source");
  if (answer && (view==="Recorded")!==(sent===answer.payload)) mark("receipt");
}

for (const [name,program] of Object.entries(programs)) {
  const dir=join(root,name+"-brief");
  const {evidence:e}=JSON.parse(readFileSync(join(dir,"report.json")));
  assert.equal(readFileSync(e.current.file,"utf8"),program);
  assert.equal(e.corrections.digest,e.currentInduction.digest);
  for (const q of e.corrections.checks) {
    const script=readFileSync(join(dir,"current",q.proof.file),"utf8");
    assert.equal(createHash("sha256").update(script).digest("hex"),q.proof.digest);
    const answers=execFileSync("z3",["-in"],{input:script,encoding:"utf8",timeout:20000});
    assert.deepEqual(answers.trim().split(/\s+/),q.proof.expected);
    counts.solverAnswers+=q.proof.expected.length;
    counts.checks++;
    crossCheck(name,q.claim);
    for (const t of [...q.trials,...(q.contrasts??[])]) {
      const write=t.requests.find(c=>c.kind==="Controller.resize");
      if (write) assert.equal(write.payload.workers,t.observed.sent);
      sample(name,examples,t.commits.map(c=>c.input),write,t.commits.at(-1).views.v1);
      counts.histories++;
    }
  }
  for (const row of e.remoteRules.rows) for (const t of row.examples??[])
    sample(name,other,t.inputs,[t.request,t.source].find(x=>x?.kind==="Controller.resize"),t.views.v1);
  for (const row of e.currentExchanges.rows) for (const pair of row.pairs??[])
    for (const t of [pair.before,pair.after]) sample(name,other,t.inputs,t.write);
}

const summary={...counts,conditionsInCorrectionProofs:proved.size,correctionExamples:[...examples],
  otherExamples:[...other],distinctFailures:new Set([...examples,...other]).size};
console.log(process.argv.includes("--json")?JSON.stringify(summary):summary);

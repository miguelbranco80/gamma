// Compare rule rows with the compiler's separate walk over source exits.
// Check the solver files from disk after a round trip through report JSON.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {checkedRefusals} from "../../compiler/bin/model/event-refusal.mjs";
import {countEvents,checkedEvents} from "../../compiler/bin/model/event-coverage.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {eventMultiple,checkedMultiple} from "../../compiler/bin/model/event-multiple.mjs";
import {eventRules,checkedRules} from "../../compiler/bin/model/event-replay.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
assert(process.argv.length>2,"Pass Gamma programs");
const singles={callers:0,noSend:0,oneSend:0,multiple:0,guarded:0,admitted:0,refused:0,open:0,conflicts:0};
const extra={forks:0,noSend:0,oneSend:0,multiple:0,submitted:0,timers:0,proved:0,cases:0};
const totals={files:0,candidates:0,open:0,proved:0,branches:0,examples:0,fifo:0,complete:0,resolved:0,unresolvedFields:0};
// Compare the ordered active list and every excluded site with a
// separate traversal of the exact source exit, including alternatives.
function auditConflict({state,event,line,refusal},coverage,dir) {
  const {proof,sites,activation,failed}=refusal.conflict;
  const path=join(dir,proof.file);
  assert.equal(hash(readFileSync(path,"utf8")),proof.digest);
  const answers=execFileSync("z3",[path],{encoding:"utf8"}).trim().split("\n");
  assert.deepEqual(answers,proof.expected);
  if (!sites) return assert.deepEqual(answers.slice(-3),["sat","sat","unsat"]);
  const handlers=coverage.filter(([s,e,l])=>s===state && e===event && l===line);
  assert.equal(handlers.length,1);
  const [, ,at,calls]=handlers[0][5][activation?.index??0];
  const omitted=new Set(activation?.inactive.map(s=>s.operation));
  const all=calls.map(([operation,,line])=>({operation,line}));
  assert.deepEqual(sites.map(({operation,line})=>({operation,line})),all.filter(s=>!omitted.has(s.operation)));
  assert.deepEqual(refusal.commands.map(c=>c.kind),sites.map(s=>s.operation));
  assert.equal(refusal.rule.operation,sites[failed].operation);
  const response=["sat","sat",...sites.map(s=>s.alone),"unsat"];
  if (activation) {
    assert.equal(activation.line,at);
    assert.deepEqual(activation.inactive,all.filter(s=>omitted.has(s.operation)));
    assert.ok(calls.every(([operation,,,conditional])=>!omitted.has(operation) || conditional));
    assert.deepEqual(answers,["unsat",...response,"unsat","sat"]);
  } else assert.deepEqual(answers,[...response,"sat"]);
}

// The union proof has a feasibility question per represented choice.
// A calculated label can split a single source exit into several such
// questions. An infeasible source exit has its own negative check.
function alternatives(cell) {
  const {calculation,outcomes}=cell;
  assert.ok(!(calculation && outcomes));
  if (calculation) return calculation.cases;
  if (!outcomes) return [cell];
  const values=outcomes.values;
  assert.ok(values.length>1 && values.every(x=>typeof x==="string"));
  assert.equal(new Set(values).size,values.length);
  const output=cell.equations.outputs.find(x=>x.field===outcomes.field);
  assert.equal(output.type,"String");
  const literals=new Set();
  function visit(term) {
    if (typeof term==="string") { literals.add(term); return; }
    assert.equal(term[0],"ite");
    visit(term[2]);
    visit(term[3]);
  }
  visit(output.formula);
  assert.deepEqual([...literals].filter(v=>values.includes(v)),values);
  labels+=values.length;
  return values;
}

let activations=0,labels=0;
for (const file of process.argv.slice(2)) {
  totals.files++;
  const p=JSON.parse(execFileSync(bin,["__induction-plan",file],{maxBuffer:16<<20}));
  // Count all source handlers, including jobs that the projection,
  // selection or budget omitted. Neither init nor implicit ignore is a handler.
  const jobs=p.coverage.filter(([,event])=>p.callers.includes(event) ||
    p.timers.some(t=>t.event===event));
  for (const [from,event,,,,routes] of jobs) {
    assert.ok(routes.length);
    if (routes.length!==1) { extra.forks++; continue; }
    const n=routes[0][3].length;
    if (!n) extra.noSend++;
    else if (n===1) extra.oneSend++;
    else extra.multiple++;
    if (p.timers.some(t=>t.event===event)) extra.timers++;
  }
  const dir=mkdtempSync(join(tmpdir(),"gamma-rules-"));
  try {
    const digest=hash(p.source);
    const run=await eventRules(bin,file,digest,dir,{direct:true});
    // Count source exits and generated request guards independently.
    let guarded;
    const expected=[];
    for (const [state,event,line,,,exits] of p.coverage) {
      if (exits.length!==1 || !p.callers.includes(event)) continue;
      singles.callers++;
      const sends=exits[0][3].map(([operation,,line])=>({operation,line}));
      if (!sends.length) { singles.noSend++; continue; }
      if (sends.length===1) singles.oneSend++;
      else singles.multiple++;
      if (!guarded) {
        const program=await enforcedProgram(bin,file);
        assert.equal(program.info.digest,digest);
        guarded=new Set((program.layout.rules??[]).filter(r=>!r.reply&&!r.from).map(r=>r.operation));
      }
      if (sends.some(s=>guarded.has(s.operation))) expected.push({state,event,line,sends});
    }
    singles.guarded+=expected.length;
    const actual=run?.singleExits??[];
    assert.deepEqual(actual.map(({state,event,line,sends})=>({state,event,line,sends})),expected,file);
    const refusals=run ? checkedRefusals(JSON.parse(JSON.stringify(run)),digest) : [];
    for (const x of refusals) if (x.refusal.conflict?.activation) {
      auditConflict(x,p.coverage,dir);
      activations++;
    }
    const multi=await eventMultiple(bin,file,digest,dir);
    if (multi) assert.equal(multi.status,"analyzed",file+" "+multi.error);
    const checked=multi?checkedMultiple(JSON.parse(JSON.stringify(multi)),digest):[];
    for (const row of actual) {
      const match=checked.find(r=>r.state===row.state && r.event===row.event && r.line===row.line);
      // The refusal search stays open when the projection allows a
      // command. Require an independent positive proof and a joint run
      // before counting admission of every site on a single exit.
      if (match?.admission?.status==="proved") {
        const {proof,sites,fields}=match.admission;
        const path=join(dir,proof.file);
        assert.equal(row.status,"open");
        assert.deepEqual(sites.map(({operation,line})=>({operation,line})),row.sends);
        assert.equal(hash(readFileSync(path,"utf8")),proof.digest);
        const answers=execFileSync("z3",[path],{encoding:"utf8"}).trim().split("\n");
        assert.deepEqual(answers,proof.expected);
        const runs=[...match.examples,...(match.replays??[])];
        assert.deepEqual(answers,[...(fields.length?["sat","unsat"]:[]),"sat","unsat",...runs.map(()=>"sat")]);
        const joint=runs.find(x=>x.requests?.length===sites.length);
        if (joint) {
          assert.deepEqual(joint.requests.map(x=>x.kind),row.sends.map(x=>x.operation));
          singles.admitted++;
          console.log(file,row.state,row.event,"admission proved and all sites issued together");
          continue;
        }
      }
      if (row.status==="open" && match?.admission?.status==="refused") {
        const {refusals}=match.admission;
        assert.ok(refusals.length);
        for (const x of refusals) {
          const active=row.sends.filter((_,i)=>(1<<i)&x.mask);
          const attempted=x.commands.map(c=>c.kind);
          assert.ok(attempted.length);
          assert.deepEqual(attempted,active.slice(0,attempted.length).map(s=>s.operation));
          assert.equal(x.rule.operation,attempted.at(-1));
        }
        singles.refused++;
        console.log(file,row.state,row.event,"observed refusal on selected arguments");
        continue;
      }
      if (row.status==="open") {
        singles.open++;
        console.log(file,row.state,row.event,"single open",row.reason);
        continue;
      }
      assert.equal(row.status,"conflict");
      const matches=refusals.filter(x=>x.state===row.state && x.event===row.event);
      assert.equal(matches.length,1+(row.additionalRefusals?.length??0));
      for (const x of matches) if (!x.refusal.conflict.activation) auditConflict(x,p.coverage,dir);
      singles.conflicts++;
    }
    const e={eventRules:run,eventMultiple:multi};
    e.eventCoverage=countEvents(inductionPlan(bin,file,digest,{events:true}),await enforcedProgram(bin,file),e);
    const covered=checkedEvents(JSON.parse(JSON.stringify(e)),digest);
    assert.equal(covered.totals.handlers,jobs.length);
    assert.equal(covered.totals.exits,jobs.reduce((n,r)=>n+r[5].length,0));
    const submitted=[...(run?.rows??[]),...(run?.direct??[]),...(multi?.rows??[])];
    const names=([s,e,l])=>JSON.stringify([s,e,l]);
    const actualKeys=submitted.map(r=>names([r.state,r.event,r.line]));
    const known=new Set(jobs.map(names));
    assert.equal(new Set(actualKeys).size,actualKeys.length);
    for (const key of actualKeys) assert.ok(known.has(key),file+" · "+key);
    for (const row of jobs) if (!actualKeys.includes(names(row)) && row[5].length===1 &&
        !multi?.truncated && !run?.truncated && !run?.directTruncated)
      assert.fail(file+" · missing handler "+names(row));
    extra.submitted+=submitted.filter(r=>jobs.some(j=>j[5].length===1 && j[0]===r.state && j[1]===r.event)).length;
    totals.candidates+=jobs.length;
    if (!jobs.length && !expected.length) {assert.equal(run,undefined);continue;}
    if (run) assert.equal(run.status,"analyzed",file+" "+run.error);
    const rows=run ? checkedRules(JSON.parse(JSON.stringify(run)),digest,{direct:true}) : [];
    rows.push(...checked);
    assert.equal(covered.totals.proved,rows.length);
    assert.equal(covered.totals.complete,rows.filter(r=>r.complete && r.claim.cells.every(c=>!c.unknown.length)).length);
    for (const [state,event,line,,,exits] of jobs) {
      const find=r=>r.state===state && r.event===event;
      const row=rows.find(find);
      if (!row) {
        console.log(file,state,event,"open",covered.rows.find(find)?.reason ?? "missing");
        totals.open++;
        continue;
      }
      const {claim,examples,targets,proof}=row;
      assert.equal(claim.line,line);
      const timer=p.timers.find(t=>t.state===state && t.event===event);
      assert.equal(claim.timer,p.timers.some(t=>t.event===event));
      assert.equal(!!claim.outside,claim.timer && !timer);
      assert.equal(claim.delayMs,timer?.delayMs);
      for (const sample of [...examples,...(row.replays??[])]) {
        const x=sample.transfer;
        if (!x) { assert.ok(!claim.outside); continue; }
        const source=p.timers.find(t=>t.state===x.state && t.event===event);
        const {batch,decision,inputs}=sample;
        const fired=inputs.filter(i=>i.event?.timerId===x.timerId);
        assert.equal(fired.length,1);
        assert.notEqual(fired[0],inputs.at(-1));
        assert.deepEqual(fired[0],{event:{kind:event,timerId:x.timerId,payload:{at:x.dueAtMs}},atMs:x.firedAtMs});
        assert.equal(source.delayMs+x.armedAtMs,x.dueAtMs);
        assert.ok(x.dueAtMs<=x.firedAtMs && x.firedAtMs<=x.replayedAtMs);
        assert.equal(batch.alarms.find(a=>a.id===x.timerId).status,"Fired");
        assert.equal(batch.order[decision].phase,"Replay");
        assert.deepEqual(batch.order[decision].input,fired[0].event);
        assert.equal(batch.order[decision].atMs,x.replayedAtMs);
        assert.equal(inputs.at(-1).atMs,x.replayedAtMs);
      }
      if (exits.length===1) extra.proved++;
      const path=join(dir,proof.file);
      assert.equal(hash(readFileSync(path,"utf8")),proof.digest);
      const answers=execFileSync("z3",[path],{encoding:"utf8"}).trim().split("\n");
      assert.deepEqual(answers,proof.expected);
      if (claim.activations) {
        assert.equal(answers[0],"sat");
        assert.equal(answers.at(-1),"unsat");
        const sites=exits[0][3];
        assert.equal(claim.activations.length,2**sites.length);
        for (const [mask,v] of claim.activations.entries()) {
          assert.equal(v.mask,mask);
          assert.deepEqual(v.sites,sites.flatMap((_,i)=>mask&(1<<i)?[i]:[]));
        }
        const required=claim.activations.filter(x=>x.typed && !claim.freshExcluded.includes(x.mask));
        assert.deepEqual(examples.map(e=>e.mask).sort((a,b)=>a-b),required.map(x=>x.mask));
        for (const e of [...examples,...(row.replays??[])])
          assert.deepEqual(e.requests.map(q=>q.kind),claim.activations[e.mask].sites.map(i=>sites[i][0]));
      } else {
        const excluded=exits.flatMap((x,index)=>claim.cells.some(c=>c.index===index)?[]:[{index,line:x[2]}]);
        assert.deepEqual(claim.excluded??[],excluded);
        assert.deepEqual(answers,[...claim.cells.flatMap(c=>alternatives(c).map(()=>"sat")),
          ...excluded.map(()=>"unsat"),"unsat"]);
      }
      for (const c of claim.cells) {
        const sites=c.requests ?? (c.queue?[c.queue]:[]);
        assert.deepEqual([c.to,c.entered,c.line,sites.map(q=>[q.operation,q.kind,q.line,!!q.when]),
          [],c.arm?[c.arm.event,c.arm.delayMs]:null],exits[c.index]);
        assert.equal(c.terminal,p.states.find(s=>s.tag===c.to).terminal);
        if (c.calculation) {
          assert.ok(c.calculation.cases.length);
          extra.cases+=c.calculation.cases.length;
        }
        totals.branches++;
        totals.unresolvedFields+=c.unknown.length;
        for (const field of c.unknown) console.log(file,state,event,"open value",field,"L"+c.line);
      }
      assert.equal(row.complete,examples.length===targets);
      if (row.complete) totals.complete++;
      if (claim.cells.every(c=>!c.unknown.length)) totals.resolved++;
      for (const replay of row.replays ?? []) {
        const selected=replay.batch.order[replay.decision];
        assert.equal(selected.input.kind,event);
        assert.equal(selected.next.tag,claim.cells.find(c=>c.index===replay.index).to);
        if (replay.transfer) assert.deepEqual(replay.batch.before[replay.decision-1],selected.input);
        else assert.equal(replay.batch.before.length,2);
        assert.equal(replay.index,examples[replay.example].index);
        totals.fifo++;
      }
      totals.proved++;
      totals.examples+=examples.length;
      console.log(file,state,event,examples.length+"/"+targets);
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
assert.equal(extra.forks+extra.noSend+extra.oneSend+extra.multiple,totals.candidates);
assert.equal(totals.proved+totals.open,totals.candidates);
assert.equal(singles.conflicts+singles.open+singles.admitted+singles.refused,singles.guarded);
if (labels) console.log(JSON.stringify({labels}));
if (activations) console.log(JSON.stringify({activations}));
console.log(JSON.stringify({singleExits:singles}));
console.log(JSON.stringify({extra}));
console.log(JSON.stringify(totals));

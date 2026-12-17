// An independent check of each inductive set using the compiler's complete
// decision inventory. This does not rely on the closure implementation.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {resolve} from "node:path";
import {callerActions,checkedActions} from "../../compiler/bin/model/caller-action-run.mjs";
import {callerActionLines} from "../../compiler/bin/model/caller-action-text.mjs";
import {replyTables} from "../../compiler/bin/model/reply-table-run.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
assert(process.argv.length>2,"Pass one or more Gamma sources");
const totals={files:0,outside:0,unverified:0,proved:0,cells:0,stop:0,queue:0,read:0,ignore:0,handler:0,
  cleanStops:0,once:0,edges:0,targets:0,samples:0,restarts:0,complete:0,compact:0,readRules:0,changedInputs:0};
for (const file of process.argv.slice(2)) {
  totals.files++;
  const raw=JSON.parse(execFileSync(gamma,["__induction-plan",file],{maxBuffer:16<<20})), plan=inductionPlan(gamma,file);
  const rules=await eventRules(gamma,file,plan.digest,undefined,{direct:true});
  const tables=await replyTables(gamma,file,plan.digest,plan,undefined,undefined,rules);
  const report=await callerActions(gamma,file,plan.digest,plan,rules,undefined,tables);
  if (!report) {totals.outside++;continue;}
  if (report.status==="unverified") {
    totals.unverified++;
    console.log(file,report.status,report.error);
    continue;
  }
  assert.equal(report.status,"proved",file+" "+report.error);
  const c=checkedActions(JSON.parse(JSON.stringify(report)),plan.digest);
  assert.ok(c);
  totals.proved++;
  const before=new Set(c.noPriorWrites),after=new Set(c.noFutureWrites);
  for (const [from,,,,,exits] of raw.coverage) {
    for (const [to,,,commands] of exits) {
      const write=commands.some(([,kind])=>kind==="write");
      if (before.has(to)) assert.ok((from===null || before.has(from)) && !write);
      if (after.has(from)) assert.ok(after.has(to) && !write);
      totals.edges++;
    }
  }
  const terminal=raw.states.filter(s=>s.terminal).map(s=>s.tag).sort();
  assert.deepEqual(c.finals.slice().sort(),terminal);
  assert.deepEqual(c.callers,raw.callers);
  const n=(raw.states.length-terminal.length)*raw.callers.length;
  assert.equal(n,c.rows.length);
  totals.cells+=n;
  for (const {tag} of raw.states.filter(s=>!s.terminal)) for (const event of raw.callers) {
    const r=c.rows.find(x=>x.state===tag && x.event===event);
    assert.ok(r);
    totals[r.kind]++;
    if (r.read?.status==="proved") {
      totals.readRules++;
      assert.equal(r.kind,"read");
      const {example:a,alternative:b}=r.read;
      assert.equal(a.prior.tag,tag);
      assert.equal(a.state.tag,r.to);
      assert.ok(a.request.readonly && a.request.kind===r.operation);
      if (b) {
        totals.changedInputs++;
        assert.deepEqual(a.inputs.slice(0,-1),b.inputs.slice(0,-1));
        assert.notDeepEqual(a.inputs.at(-1).event.payload,b.inputs.at(-1).event.payload);
        assert.deepEqual(a.prior,b.prior);
      }
    }
    const parts=raw.coverage.filter(([s,e])=>s===tag && e===event);
    assert.equal(parts.length,Number(r.kind!=="ignore"));
    if (r.kind==="ignore") continue;
    const [[,,line,,,exits]]=parts;
    assert.equal(r.line,line);
    if (r.kind==="handler") continue;
    if (r.kind==="stop") {
      assert.ok(terminal.includes(r.to));
      if (before.has(tag)) totals.cleanStops++;
    } else if (r.kind==="queue" && before.has(tag) && after.has(r.to)) totals.once++;
    for (const [to,entered,,requests,local] of exits) {
      assert.ok(entered && to===r.to && !local.length);
      assert.deepEqual(requests.map(([k,m,,guarded])=>[k,m,guarded]),
        r.kind==="stop" ? [] : [[r.operation,r.kind==="read"?"read":"write",false]]);
    }
  }
  assert.equal(report.samples.length,new Set(report.samples.map(s=>s.cell)).size);
  const confirmed=report.samples.length;
  for (const s of report.samples) {
    assert.notEqual(c.rows[s.cell].kind,"handler");
    if (s.reboots) {
      assert.equal(s.reboots.length,1);
      assert.ok(s.inputs.some(x=>x.event?.kind===s.reboots[0].kind+"::UncertainCrash"));
      totals.restarts++;
    }
  }
  totals.targets+=c.rows.filter(r=>r.kind!=="handler").length;
  totals.samples+=confirmed;
  totals.complete+=Number(confirmed===n);
  const compact=callerActionLines(report,plan.digest,true);
  totals.compact+=Number(!!compact.length);
  if (compact.length) {
    if (!c.rows.some(r=>r.kind==="read")) assert.equal(confirmed,n);
    else for (const line of compact) {
      const event=line.split(" · ")[0];
      assert.ok(c.callers.includes(event));
      for (const [i,row] of c.rows.entries()) if (row.event===event) {
        assert.ok(["stop","ignore"].includes(row.kind));
        assert.ok(report.samples.some(s=>s.cell===i));
        assert.ok(line.includes(row.state));
      }
    }
  }
  console.log(file,confirmed+"/"+n,c.rows.map(r=>r.kind[0]).join(""),compact[0]??"");
}
console.log(JSON.stringify(totals));

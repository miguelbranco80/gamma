// Audit the direct cases separately from the existing branching table.
// Re-read the independent lowered inventory and rerun each saved query.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {crosscheck} from "../../compiler/bin/model/crosscheck.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {readSafety} from "../../compiler/bin/model/read-safety.mjs";
import {checkedInitial} from "../../compiler/bin/model/start-read.mjs";
import {checkedStart,startRules} from "../../compiler/bin/model/start-replay.mjs";
import {gamma} from "./choice-cases.mjs";

const totals={files:0,branching:0,branchingProved:0,direct:0,proved:0,open:0,linked:0,writers:0,examples:0,
  noRequests:0,requests:0,timers:0,saved:0,requestFields:0,unresolved:0,views:0,reads:0};
const count=p=>p.values.length+p.options.length+(p.tags?.length??0);
function audit(dir,proof) {
  const path=join(dir,proof.file);
  assert.equal(hash(readFileSync(path)),proof.digest);
  assert.deepEqual(execFileSync("z3",[path],{encoding:"utf8"}).trim().split("\n"),proof.expected);
}

const files=process.argv.slice(2);
if (files[0]==="--graph") { files.shift(); totals.graph=0; }
assert(files.length,"Pass Gamma programs");
for (const file of files) {
  totals.files++;
  const p=JSON.parse(execFileSync(gamma,["__induction-plan",file],{maxBuffer:16<<20}));
  const digest=hash(p.source),start=p.coverage.filter(([from])=>from===null);
  assert.equal(start.length,1);
  const [[,,line,,,exits]]=start;
  const dir=mkdtempSync(join(tmpdir(),"gamma-initial-"));
  try {
    const run=await startRules(gamma,file,digest,dir,{direct:true});
    assert.notEqual(run.status,"disagreement",file+" "+run.error);
    if (exits.length!==1) {
      totals.branching++;
      if (checkedStart(run,digest)) totals.branchingProved++;
      assert.equal(checkedInitial({startRules:run},digest),undefined);
      continue;
    }
    totals.direct++;
    if (run.status!=="proved") {
      totals.open++;
      console.log(file,run.status,run.error);
      continue;
    }
    const safety=await readSafety(gamma,file,digest,dir);
    assert.notEqual(safety?.status,"disagreement",file+" "+safety?.error);
    const e=JSON.parse(JSON.stringify({startRules:run,readSafety:safety}));
    const row=checkedInitial(e,digest);
    assert.ok(row,file);
    const {cell:c,example:x,reads}=row;
    assert.equal(row.line,line);
    const sends=c.requests.map(({queue:q})=>[q.operation,q.kind,q.line,false]);
    assert.deepEqual([c.to,c.entered,c.line,sends,[],c.arm?[c.arm.event,c.arm.delayMs]:null],exits[0]);
    assert.equal(c.terminal,p.states.find(s=>s.tag===c.to).terminal);
    assert.equal(x.state.tag,c.to);
    assert.deepEqual(x.requests.map(q=>[q.kind,q.readonly,q.status,q.claimGen]),
      sends.map(([op,kind])=>[op,kind==="read","Pending",0]));
    assert.deepEqual(x.timers,c.arm?[{name:c.arm.event,due:x.input.atMs+c.arm.delayMs}]:[]);
    assert.deepEqual(run.proof.expected,Array.from({length:Math.max(1,sends.length)},()=>["sat","unsat"]).flat());
    audit(dir,run.proof);
    if (totals.graph!==undefined) {
      const out=join(dir,"model");
      execFileSync(gamma,["verify",file,"--automatic","--out",out],{timeout:180000,maxBuffer:48<<20});
      const graph=await crosscheck(gamma,file,out,undefined,undefined,undefined,undefined,undefined,undefined,
        {startRules:e.startRules});
      assert.equal(graph.status,"sampled",graph.error??graph.disagreement?.reason);
      assert.equal(graph.explored.startPaths.completed,row.assignment ? 3 : 1);
      assert.ok(checkedInitial({...e,currentExecutions:graph},digest));
      totals.graph++;
    }
    for (const {view} of reads) {
      assert.ok(Object.hasOwn(x.views,view));
      const version=safety.versions.find(v=>v.view===view);
      for (const a of version.arms) if (a.proof) audit(dir,a.proof);
    }
    totals.proved++;
    totals.writers+=Number(!!row.assignment);
    totals.examples+=run.examples.length;
    totals.linked+=Number(!!x.caller);
    totals.noRequests+=Number(!sends.length);
    totals.requests+=sends.length;
    totals.timers+=x.timers.length;
    totals.saved+=count(c);
    totals.requestFields+=c.requests.reduce((n,q)=>n+count(q),0);
    totals.unresolved+=[c,...c.requests].reduce((n,q)=>n+q.unknown.length,0);
    totals.views+=Object.keys(x.views).length;
    totals.reads+=reads.length;
    console.log(file,c.to,sends.length,"requests",reads.length,"checked initial views");
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
assert.equal(totals.proved+totals.open,totals.direct);
assert.equal(totals.direct+totals.branching,totals.files);
console.log(JSON.stringify(totals));

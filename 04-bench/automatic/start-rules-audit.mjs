// Count guarded startup tables. Re-read the separate decision inventory
// and check the exact SMT file after a JSON round trip.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {gamma} from "./choice-cases.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {startRules,checkedStart} from "../../compiler/bin/model/start-replay.mjs";

const totals={files:0,branching:0,open:0,proved:0,sourceExits:0,cases:0,examples:0,requests:0,unknown:0};
assert(process.argv.length>2,"Pass Gamma programs");
for(const file of process.argv.slice(2)) {
  totals.files++;
  const p=JSON.parse(execFileSync(gamma,["__induction-plan",file],{maxBuffer:16<<20}));
  const start=p.coverage.filter(([from])=>from===null);
  assert.equal(start.length,1);
  const [[,,line,,,exits]]=start;
  const dir=mkdtempSync(join(tmpdir(),"gamma-start-"));
  try {
    const digest=hash(p.source);
    const run=await startRules(gamma,file,digest,dir);
    if (exits.length===1) { assert.equal(run,undefined); continue; }
    totals.branching++;
    totals.sourceExits+=exits.length;
    assert.notEqual(run.status,"disagreement",run.error);
    if (run.status!=="proved") {
      totals.open++;
      console.log(file,run.status,run.error);
      continue;
    }
    const row=checkedStart(JSON.parse(JSON.stringify(run)),digest);
    assert.ok(row,file);
    const {claim,examples,proof}=row;
    assert.equal(claim.line,line);
    const path=join(dir,proof.file);
    assert.equal(hash(readFileSync(path)),proof.digest);
    const width=Math.max(1,...exits.map(r=>r[3].length));
    const expected=Array.from({length:width},()=>[...claim.cells.map(()=>"sat"),"unsat"]).flat();
    assert.deepEqual(execFileSync("z3",[path],{encoding:"utf8"}).trim().split("\n"),expected);
    assert.deepEqual(proof.expected,expected);
    for(const [i,c] of claim.cells.entries()) {
      const sends=c.requests.map(({queue:q})=>[q.operation,q.kind,q.line,false]);
      assert.deepEqual([c.to,c.entered,c.line,sends,[],c.arm?[c.arm.event,c.arm.delayMs]:null],exits[c.index]);
      assert.equal(c.terminal,p.states.find(s=>s.tag===c.to).terminal);
      assert.equal(examples[i].index,c.index);
      assert.equal(examples[i].state.tag,c.to);
      assert.deepEqual(examples[i].requests.map(q=>[q.kind,q.status,q.claimGen]),
        sends.map(([op])=>[op,"Pending",0]));
      totals.requests+=sends.length;
      totals.unknown+=c.unknown.length+c.requests.reduce((n,r)=>n+r.unknown.length,0);
    }
    totals.cases+=claim.cells.length;
    totals.examples+=examples.length;
    totals.proved++;
    console.log(file,claim.cells.map(c=>c.to).join(", "),examples.length,"SQLite starts");
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
assert.equal(totals.proved+totals.open,totals.branching);
console.log(JSON.stringify(totals));

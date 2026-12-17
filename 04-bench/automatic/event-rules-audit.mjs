// Compare rule rows with the compiler's separate walk over source exits.
// Check the solver files from disk after a round trip through report JSON.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {eventRules,checkedRules} from "../../compiler/bin/model/event-replay.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
assert(process.argv.length>2,"Pass Gamma programs");
const totals={files:0,candidates:0,open:0,proved:0,branches:0,examples:0,fifo:0,complete:0,resolved:0,unresolvedFields:0};
for (const file of process.argv.slice(2)) {
  totals.files++;
  const p=JSON.parse(execFileSync(bin,["__induction-plan",file],{maxBuffer:16<<20}));
  const jobs=p.coverage.filter(([from,event,,,,routes])=>routes.length>1 &&
    (p.callers.includes(event) || p.timers.some(t=>t.state===from && t.event===event)));
  totals.candidates+=jobs.length;
  const dir=mkdtempSync(join(tmpdir(),"gamma-rules-"));
  try {
    const digest=hash(p.source);
    const run=await eventRules(bin,file,digest,dir);
    if (!jobs.length) {assert.equal(run,undefined);continue;}
    assert.equal(run.status,"analyzed",file+" "+run.error);
    const rows=checkedRules(JSON.parse(JSON.stringify(run)),digest);
    for (const [state,event,line,,,exits] of jobs) {
      const find=r=>r.state===state && r.event===event;
      const row=rows.find(find);
      if (!row) {
        console.log(file,state,event,"open",run.rows.find(find)?.reason ?? "budget");
        totals.open++;
        continue;
      }
      const {claim,examples,targets,proof}=row;
      assert.equal(claim.line,line);
      const path=join(dir,proof.file);
      assert.equal(hash(readFileSync(path,"utf8")),proof.digest);
      assert.deepEqual(execFileSync("z3",[path],{encoding:"utf8"}).trim().split("\n"),
        [...claim.cells.map(()=>"sat"),"unsat"]);
      for (const c of claim.cells) {
        const q=c.queue;
        assert.deepEqual([c.to,c.entered,c.line,q?[[q.operation,q.kind,q.line,false]]:[],
          [],c.arm?[c.arm.event,c.arm.delayMs]:null],exits[c.index]);
        assert.equal(c.terminal,p.states.find(s=>s.tag===c.to).terminal);
        totals.branches++;
        totals.unresolvedFields+=c.unknown.length;
      }
      assert.equal(row.complete,examples.length===targets);
      if (row.complete) totals.complete++;
      if (claim.cells.every(c=>!c.unknown.length)) totals.resolved++;
      for (const replay of row.replays ?? []) {
        const selected=replay.batch.order[replay.decision];
        assert.equal(selected.input.kind,event);
        assert.equal(selected.next.tag,claim.cells.find(c=>c.index===replay.index).to);
        assert.equal(replay.batch.before.length,2);
        assert.equal(replay.index,examples[replay.example].index);
        totals.fifo++;
      }
      totals.proved++;
      totals.examples+=examples.length;
      console.log(file,state,event,examples.length+"/"+targets);
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
assert.equal(totals.proved+totals.open,totals.candidates);
console.log(JSON.stringify(totals));

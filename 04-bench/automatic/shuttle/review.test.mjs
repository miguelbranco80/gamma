import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {brief} from "../../../compiler/bin/model/brief.mjs";
import {checkedCorrections} from "../../../compiler/bin/model/corrections.mjs";
import {correctionLines} from "../../../compiler/bin/model/correction-text.mjs";
import {hash} from "../../../compiler/bin/model/load.mjs";
import {solve} from "../../../compiler/bin/model/source-prefix.mjs";
import {fixture,gamma} from "../choice-cases.mjs";
import {versions} from "./edits.mjs";

function inspect(t,source,short=true) {
  const {dir,file}=fixture(t,source);
  const out=join(dir,"result"),current=join(out,"current");
  const result=spawnSync(gamma,["review",file,"--out",out,...short?["--brief"]:[]],
    {cwd:dir,encoding:"utf8",timeout:150000,maxBuffer:16<<20});
  assert.equal(result.status,0,result.stderr||result.stdout);
  const report=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(report.status,"analyzed");
  return {out,current,report,text:result.stdout};
}

test("one program at a time · five different rules and the same equivalent rewrite",t=>{
  const results={};
  for (const [name,source] of Object.entries(versions)) {
    const {out,current,report,text}=inspect(t,source);
    const e=report.evidence;
    const [q,...extra]=checkedCorrections(e,current);
    assert.ok(q && !extra.length,e.corrections?.error??text);
    const script=readFileSync(join(current,q.proof.file),"utf8");
    assert.deepEqual(solve(script,{bytes:8<<20}).split("\n"),q.proof.expected);
    assert.equal(brief(report,out),text.trimEnd());
    assert.equal(checkedCorrections(e).length,1);
    const lines=correctionLines(e,out,true);
    assert.equal(lines.length,6);
    for (const line of lines) assert.ok(line.length<=126 && text.includes(line),text);
    assert.ok(text.includes("Fresh runs, committed handlers."));
    assert.equal((text.match(/SQLite ·/g)??[]).length,2);
    assert.ok(text.includes("latest is the last handled Correct.passengers"));
    assert.ok(text.includes("asked = "+(name==="newEcho"?"latest":"start.initial")+
      " and seats ≥ "+(name==="oldFit"?"start.initial":"latest")));
    assert.ok(text.includes("Queued Depot.book.passengers = "+
      (name==="original"?"start.initial":name==="capacity"?"Offered.seats":"latest")+"."),text);
    const condition=name==="partial"?"≤ the queued amount":["original","capacity"].includes(name)?"= latest":"= the queued amount";
    assert.ok(text.includes("enter Ready exactly when passengers "+condition),text);
    assert.ok(text.includes(name==="partial"?"Confirmed 1, 2, 3 → Ready":"Confirmed 3 → Ready"));
    results[name]=lines;
  }
  assert.deepEqual(results.reversed,results.base);
  assert.equal(new Set(Object.values(results).map(x=>JSON.stringify(x.slice(0,4)))).size,6);
});

test("edited proof, samples and sources cannot earn a short rule from the original script",t=>{
  const {report,current,out,text}=inspect(t,versions.original,false);
  const r=report.evidence.corrections,[q]=r.checks;
  assert.ok(text.includes("Queued Depot.book.passengers = start.initial."),text);
  const redraw=copy=>{
    assert.deepEqual(checkedCorrections(copy.evidence,current),[]);
    assert.doesNotMatch(brief(copy,out),/latest is the last handled/);
  };
  for (const damage of [
    e=>e.currentExecutions.program.ignoredEnforcements++,
    e=>e.currentInduction.digest="stale",
    e=>e.currentInduction.assignments.proof.expected.pop(),
    (_,c)=>c.claim.rows[0].conditions.pop(),
    (_,c)=>c.claim.rows[0].sources[0].source="latest",
    (_,c)=>c.claim.rows[1].sufficient=[],
    (_,c)=>c.claim.choice.start="start.other",
    (_,c)=>c.trials[0].requests[1].payload.passengers++,
    (_,c)=>c.trials[1].commits[1].attempts[0].status="Pending",
    (_,c)=>c.trials[1].observed.answer.to="Check",
    (_,c)=>c.proof.expected.pop(),
    (_,c)=>c.proof.file="source-guards.smt2"
  ]) {
    const copy=structuredClone(report),e=copy.evidence,d=e.corrections,c=d.checks[0];
    damage(e,c);
    c.proof.basis=hash(JSON.stringify([d.source,c.claim,c.proof.expected,c.trials,c.contrasts]));
    const {evidence,...body}=d;
    d.evidence=hash(JSON.stringify(body));
    redraw(copy);
  }
  for (const file of ["source-guards.smt2","source-assignments.smt2",q.proof.file]) {
    const path=join(current,file),old=readFileSync(path);
    writeFileSync(path,"(check-sat)\n");
    redraw(report);
    writeFileSync(path,old);
    assert.equal(checkedCorrections(report.evidence,current).length,1);
  }
});

test("a field cut out of the comparison can prevent the order",t=>{
  const {text}=inspect(t,versions.base.replace("o.seats < party",'o.seats < party || o.bus == "red"'));
  assert.match(text,/queue Depot.book requires asked/);
  assert.doesNotMatch(text,/queue Depot.book exactly when/);
});

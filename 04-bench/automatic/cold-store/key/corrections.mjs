// Give each one-file review only its Gamma source. Score afterwards.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {correctionLines} from "../../../../compiler/bin/model/correction-text.mjs";
import {variants} from "../variants.mjs";
import {cases,failures,names} from "./casebook.mjs";

const gamma=fileURLToPath(new URL("../../../../compiler/bin/gamma",import.meta.url));
const expected={main:"min",b:"min",e:"latest",f:"min",h:"max"};
const calculate={min:Math.min,max:Math.max,latest:n=>n};
const entails={min:["order","space","source"],latest:["order","source"],max:["source"]};
const words={min:"the smaller of latest and Room",max:"the larger of latest and Room",latest:"latest"};
const solve=input=>execFileSync("z3",["-in"],{input,timeout:15000,encoding:"utf8"}).trim().split(/\s+/);

function replayProof(dir,q) {
  const script=readFileSync(join(dir,"current","correction-1.smt2"),"utf8");
  assert.equal(createHash("sha256").update(script).digest("hex"),q.proof.digest);
  const answers=solve(script);
  assert.deepEqual(answers,q.proof.expected);
  assert.deepEqual(answers.slice(0,2),["sat","unsat"]);
  // Falsify only the selected equation by shifting its latest order by one.
  const marker="; Different from "+JSON.stringify(q.claim.rows[0].sources[0])+"?";
  const i=script.indexOf(marker),j=script.indexOf("(check-sat)",i);
  assert.ok(i>=0 && j>i);
  const at=script.slice(0,i).match(/\(check-sat\)/g).length;
  assert.equal(answers[at],"unsat");
  const wrong=script.slice(i,j).replaceAll("currentNumber","(+ currentNumber 1)");
  assert.equal(solve(script.slice(0,i)+wrong+script.slice(j))[at],"sat");
}

function example(t,quantity) {
  const [first,...later]=t.commits,room=later.pop();
  const {ticket,requested}=first.input.init;
  const [read,write]=t.requests;
  assert.deepEqual(t.calls.map(c=>c.kind),["Depot.space"]);
  assert.deepEqual([read.kind,read.status,read.payload.ticket],["Depot.space","Settled",ticket]);
  const changes=later.map(c=>{
    assert.equal(c.input.event.kind,"Revise");
    assert.ok(c.attempts.some(a=>a.attemptId===read.attemptId && a.status==="Dispatched"));
    return c.input.event.payload.crates;
  });
  assert.ok(changes.length>=2);
  const {kind,attemptId,payload:free}=room.input.event;
  assert.deepEqual([kind,attemptId],["Depot.space::Room",read.attemptId]);
  assert.deepEqual(room.decisions[0].queued,[write.attemptId]);
  assert.deepEqual([write.kind,write.status],["Haulier.collect","Pending"]);
  const latest=changes.at(-1),sent=quantity(latest,free);
  assert.deepEqual(write.payload,{ticket,crates:sent});
  assert.deepEqual(t.observed,{start:requested,revisions:changes,latest,offered:{input:free},sent});
  return "SQLite · requested "+requested+" → Revise "+changes.join(", then ")+" → Room(value "+free+") → Haulier.collect "+sent+".";
}

const root=mkdtempSync(join(tmpdir(),"cold-store-corrections-"));
let rules=0,positive=0;
try {
  for (const [i,name] of names.entries()) {
    const file=join(root,name+".gamma"),dir=join(root,name);
    writeFileSync(file,variants[name]);
    const text=execFileSync(gamma,["review",file,"--brief","--out",dir],{encoding:"utf8",timeout:90000});
    const {evidence:e}=JSON.parse(readFileSync(join(dir,"report.json"),"utf8"));
    const lines=correctionLines(e,dir,true),source=expected[name];
    const covered=new Set();
    if (e.currentInduction.requestLimits.rows.some(row=>row.operation==="Haulier.collect" &&
      row.field==="sent.crates" && row.facts.some(f=>f.event==="Depot.space::Room" &&
        f.source==="input" && f.op==="<=" && f.shift===0))) covered.add("space");
    if (source) {
      const [q]=e.corrections.checks;
      assert.equal(e.corrections.checks.length,1);
      const [r]=q.claim.rows;
      assert.ok(r.possible && r.unique && r.exact && !r.alternative);
      assert.deepEqual(r.sources,[source==="latest"?{source}:{source,field:"input"}]);
      assert.equal(q.claim.lines.length,name==="f"?2:1);
      const quantity=calculate[source];
      for (const [start,changes,free,row] of cases)
        assert.equal(quantity(changes.at(-1)??start,free),row[i],name);
      assert.deepEqual(lines,[
        "Proved on committed steps · latest is the last handled Revise.crates, or start.requested before any.",
        "Depot.space::Room in Checking · queue Haulier.collect on every such decision.",
        "Queued Haulier.collect.crates = "+words[source]+".",
        example(q.trials[0],quantity)
      ]);
      assert.ok(text.includes(lines.map(x=>"  "+x).join("\n")));
      replayProof(dir,q);
      const stale=structuredClone(e);
      stale.corrections.checks[0].trials[0].requests[1].payload.crates++;
      assert.deepEqual(correctionLines(stale,dir,true),[]);
      entails[source].forEach(label=>covered.add(label));
      rules++;
    } else {
      assert.equal(e.corrections.status,"open",name);
      assert.deepEqual(lines,[]);
      assert.ok(!text.includes("Queued Haulier.collect.crates ="));
    }
    for (const label of covered) assert.ok(!failures[name].includes(label),name+" "+label);
    positive+=covered.size;
    console.log(name,source??"open",[...covered]);
  }
  assert.deepEqual({rules,positive},{rules:5,positive:15});
} finally {rmSync(root,{recursive:true,force:true});}

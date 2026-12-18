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
import {broken,cases,failures,names} from "./casebook.mjs";

const gamma=fileURLToPath(new URL("../../../../compiler/bin/gamma",import.meta.url));
const expected={main:"min",b:"min",e:"latest",f:"min",h:"max"};
const calculate={min:(n,b)=>Math.min(n,b),max:(n,b)=>Math.max(n,b),latest:n=>n};
const entails={min:["order","space","source"],latest:["order","source"],max:["source"]};
const words={min:"the smaller of latest and Room",max:"the larger of latest and Room",latest:"latest"};
const solve=input=>execFileSync("z3",["-in"],{input,timeout:15000,encoding:"utf8"}).trim().split(/\s+/);

function replayProof(dir,q) {
  const script=readFileSync(join(dir,"current","correction-1.smt2"),"utf8");
  assert.equal(createHash("sha256").update(script).digest("hex"),q.proof.digest);
  const answers=solve(script);
  assert.deepEqual(answers,q.proof.expected);
  assert.deepEqual(answers.slice(0,2),["sat","unsat"]);
  // Shift the selected equation's latest order by one. For a partial
  // result, ask for the opposite of a checked comparison instead.
  const [r]=q.claim.rows,[source]=r.sources;
  const fact=r.relations[0].oneOf?"oneOf":"atMostReply";
  const marker=source?"; Different from "+JSON.stringify(source)+"?":
    "; Can the queued number break "+fact+" with input?";
  const i=script.indexOf(marker),j=script.indexOf("(check-sat)",i);
  assert.ok(i>=0 && j>i);
  const at=script.slice(0,i).match(/\(check-sat\)/g).length;
  assert.equal(answers[at],"unsat");
  const question=script.slice(i,j);
  const wrong=source?question.replaceAll("currentNumber","(+ currentNumber 1)"):
    question.replace("(not (","(and (");
  assert.equal(solve(script.slice(0,i)+wrong+script.slice(j))[at],"sat");
}

function example(t,quantity,found) {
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
  const latest=changes.at(-1),sent=quantity(latest,free,requested,changes);
  for (const fail of broken(latest,free,write.payload.crates)) found.add(fail);
  assert.deepEqual(write.payload,{ticket,crates:sent});
  assert.deepEqual(t.observed,{start:requested,revisions:changes,latest,offered:{input:free},sent});
  return "SQLite · requested "+requested+" → Revise "+changes.join(", then ")+" → Room(value "+free+") → Haulier.collect "+sent+".";
}

// Independent arithmetic, used only after running review.
const other={
  a:(n,b,start)=>start<=b?n:b,
  c:(n,b)=>n===b && n>1?n-1:Math.min(n,b),
  d:(n,b,start)=>Math.min(start,b),
  g:(n,b,start,changes)=>Math.min(b,Math.max(start,...changes))
};
const partial={a:"equals either latest or Room",c:"≤ both latest and Room",d:"≤ Room",g:"≤ Room"};
const root=mkdtempSync(join(tmpdir(),"cold-store-corrections-"));
let rules=0,original=0,positive=0,witnessed=0;
try {
  for (const [i,name] of names.entries()) {
    const file=join(root,name+".gamma"),dir=join(root,name);
    writeFileSync(file,variants[name]);
    const text=execFileSync(gamma,["review",file,"--brief","--out",dir],{encoding:"utf8",timeout:90000});
    const {evidence:e}=JSON.parse(readFileSync(join(dir,"report.json"),"utf8"));
    const lines=correctionLines(e,dir,true),source=expected[name];
    const covered=new Set(),found=new Set();
    if (e.currentInduction.requestLimits.rows.some(row=>row.operation==="Haulier.collect" &&
      row.field==="sent.crates" && row.facts.some(f=>f.event==="Depot.space::Room" &&
        f.source==="input" && f.op==="<=" && f.shift===0))) covered.add("space");
    const [q]=e.corrections.checks;
    assert.equal(e.corrections.checks.length,1);
    const [r]=q.claim.rows;
    assert.ok(r.possible && r.unique && r.exact && !r.alternative);
    assert.deepEqual(r.sources,source?[source==="latest"?{source}:{source,field:"input"}]:[]);
    assert.equal(q.claim.lines.length,name==="f"?2:1);
    const quantity=calculate[source]??other[name];
    for (const [start,changes,free,row] of cases)
      assert.equal(quantity(changes.at(-1)??start,free,start,changes),row[i],name);
    assert.deepEqual(lines.slice(0,4),[
      "Proved on committed steps · latest is the last handled Revise.crates, or start.requested before any.",
      "Depot.space::Room in Checking · queue Haulier.collect on every such decision.",
      "Queued Haulier.collect.crates "+(source?"= "+words[source]+".":partial[name]+". Exact formula open."),
      example(q.trials[0],quantity,found)
    ]);
    assert.ok(text.includes(lines.map(x=>"  "+x).join("\n")));
    assert.ok(lines.length>=5 && lines.length<=8);
    replayProof(dir,q);
    for (const t of q.contrasts) {
      const line=example(t,quantity,found);
      if (lines.includes(line)) continue;
      assert.deepEqual(t.commits.slice(0,-1),q.trials[0].commits.slice(0,-1));
      assert.deepEqual(t.calls,q.trials[0].calls);
      const n=t.commits.at(-1).input.event.payload;
      assert.ok(lines.some(l=>l.startsWith("SQLite · Change only Room.") &&
        l.includes(n+" → queued "+t.requests[1].payload.crates)));
    }
    for (const damage of [
      x=>x.trials[0].requests[1].payload.crates++,
      x=>x.contrasts[0].requests[1].payload.crates++,
      x=>x.claim.rows[0].relations[0].oneOf=!x.claim.rows[0].relations[0].oneOf
    ]) {
      const stale=structuredClone(e);
      damage(stale.corrections.checks[0]);
      assert.deepEqual(correctionLines(stale,dir,true),[]);
    }
    if (source) {
      entails[source].forEach(label=>covered.add(label));
      rules++;
    } else assert.ok(!text.includes("Queued Haulier.collect.crates ="));
    for (const label of covered) assert.ok(!failures[name].includes(label),name+" "+label);
    original+=covered.size;
    const [relations]=r.relations;
    const proven=new Set();
    if (relations.atMostLatest) proven.add("order");
    if (relations.atMostReply) proven.add("space");
    if (relations.oneOf) proven.add("source");
    assert.deepEqual(found,new Set(failures[name]));
    assert.deepEqual(proven,new Set(["order","space","source"].filter(k=>!found.has(k))));
    positive+=proven.size;
    witnessed+=found.size;
    console.log(name,source??"partial","proved",[...proven],"violated",[...found]);
  }
  assert.deepEqual({rules,original,positive,witnessed},{rules:5,original:15,positive:17,witnessed:10});
} finally {rmSync(root,{recursive:true,force:true});}

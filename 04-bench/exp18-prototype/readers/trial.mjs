// Facilitator only. The key and authors' files stay outside each reader's packet.
import assert from "node:assert/strict";
import { mkdirSync,readFileSync,writeFileSync } from "node:fs";
import { join,resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { judge } from "../../exp16-transfer/stock/cases.mjs";
import { build,edit,trial } from "../run.mjs";

const tools=["gamma","ts"];
const topics=["search","warehouse"];
const items=[
  // For each topic, three defects and three equivalences. TS uses strict equality.
  ["xs[mid] < key","xs[mid] <= key","[2], key 2 must return 0. Equality cannot be discarded."],
  ["hi = mid","hi = mid - 1","[1,2], key 2 must return 1. The edit loses position 1."],
  ["lo = 0","lo = 1","An empty array requires 0. The edit skips the first position."],
  ["xs[mid] < key","key > xs[mid]","Reversing the operands and the comparison preserves equality behavior."],
  ["lo < hi","lo != hi","The guard runs exactly while the endpoints differ because lo never passes hi.",
    "lo < hi","lo !== hi"],
  ["return lo","return hi","At termination the interval is empty and both endpoints coincide."],
  ["e.units > book.available","e.units >= book.available","The last available unit can be reserved."],
  ["book.available + old.units","book.available + book.first.units","Cancel desk 2 with unequal holds. It must return its own units."],
  ["book.fulfilled + old.units","old.units","Two shipments accumulate. The second cannot erase the first."],
  ["e.units > book.available","book.available < e.units","The reversed strict comparison preserves exact fits."],
  ["if desk == 1 { book.first } else { book.second }","if desk == 2 { book.second } else { book.first }",
    "There are exactly two desks. Both branches still choose the same ticket.",
    "desk === 1 ? book.first : book.second","desk === 2 ? book.second : book.first"],
  ["book.fulfilled + old.units","old.units + book.fulfilled","Addition of these admitted whole counts commutes."],
].map(([from,to,why,a=from,b=to],i)=>({i,topic:topics[Math.floor(i/6)],answer:i%6<3?"bug":"safe",
  gamma:[from,to],ts:[a,b],why}));
const read=file=>readFileSync(file,"utf8");
const save=(file,s)=>writeFileSync(file,typeof s==="string"?s:JSON.stringify(s,null,2)+"\n",{flag:"wx"});
const base=(topic,ext)=>read(join(import.meta.dirname,ext==="ts"?".":"..",topic+"."+ext));
const bare=(topic,text)=>topic==="search"
  ?text.replace(/^\s*(?:ensures|invariant|decreases)\b[^\n]*\n/gm,"\n").replace(/\n+/g,"\n")
  :text.split(/\nchecks\s*\{/)[0].replace(/\/\/[^\n]*/g,"").trim();
const folder=(...args)=>{const dir=join(...args);mkdirSync(dir,{recursive:true});return dir;};
const participants=Array.from({length:6},(_,i)=>"R"+(i+1));

function assignment(r) {
  const plan=[];
  for (const part of [0,1]) {
    const tool=tools[(r+part)%2];
    // R1/R4, R2/R5 and R3/R6 get complementary tools for the same edits.
    const indices=[0,6,3,9,1,10].map(i=>i-(i%3)+(i%3+r)%3);
    const block=items.filter(q=>indices.includes(q.i)===(part===0));
    for(let j=0;j<6;j++) plan.push({tool,item:block[(j+r+part*2)%6]});
  }
  return plan;
}
const plans=participants.map((_,i)=>assignment(i));
for (const plan of plans) {
  assert.equal(new Set(plan.map(p=>p.item)).size,12);
  for(const tool of tools) {
    const selected=plan.filter(p=>p.tool===tool);
    assert.equal(selected.length,6);
    assert.equal(selected.filter(p=>p.item.answer==="bug").length,3);
    assert.equal(selected.filter(p=>p.item.topic==="search").length,3);
  }
}
for (const tool of tools) {
  assert.equal(plans.filter(plan=>plan[0].tool===tool).length,3);
  for (const item of items) assert.equal(plans.flat().filter(p=>p.tool===tool && p.item===item).length,3);
}

function prepare() {
  const dir=trial("authors");
  for (const topic of topics) {
    const out=folder(dir,topic);
    save(join(out,"program.ts"),base(topic,"ts"));
    save(join(out,"program.gamma"),bare(topic,base(topic,"gamma"))+"\n");
  }
  save(join(dir,"costs.json"),Object.fromEntries(tools.map(t=>[t,{authorSeconds:null,maintenanceSeconds:null}])));
}

function pack(input) {
  const dir=trial("readers");
  for (const topic of topics) {
    const draft=read(join(input,topic,"program.gamma"));
    assert.match(draft,topic==="search"?/\bensures\b/:/\nchecks\s*\{/,"Missing authored checks");
    assert.ok(read(join(input,topic,"check.ts")).trim(),"Missing TypeScript tests");
  }
  const key=[];
  for(const [r,person] of participants.entries()) {
    const responses=[];
    for(const [j,{item,tool}] of plans[r].entries()) {
      const id=String(j+1).padStart(2,"0"), topic=item.topic;
      const file="program."+tool;
      const program=read(join(input,topic,file));
      if (tool==="gamma") assert.equal(bare(topic,program).trim(),bare(topic,base(topic,tool)).trim());
      else assert.equal(program,base(topic,tool));
      for(const version of ["before","after"]) {
        const out=folder(dir,person,id,version);
        save(join(out,file),version==="before"?program:edit(program,...item[tool]));
        if (tool==="ts") save(join(out,"check.ts"),read(join(input,topic,"check.ts")));
      }
      key.push({person,id,tool,topic,expected:item.answer,rubric:item.why,explanationCorrect:null});
      responses.push({id,decision:"",explanation:"",seconds:null});
    }
    save(join(dir,person,"responses.json"),responses);
  }
  save(join(dir,"adjudication.json"),key);
  save(join(dir,"attestation.json"),{sixDistinctHumanReviewers:false});
  save(join(dir,"costs.json"),read(join(input,"costs.json")));
}

function passes(gamma,ts) {
  return gamma.correct>=33 && (gamma.total<=0.8*ts.total || gamma.correct>=ts.correct+4);
}

function score(dir) {
  const load=file=>JSON.parse(read(join(dir,file+".json")));
  const costs=load("costs"), marks=load("adjudication");
  const report={};
  assert.equal(marks.length,72);
  assert.equal(load("attestation").sixDistinctHumanReviewers,true,"No human measurement");
  for (const tool of tools) {
    const {authorSeconds,maintenanceSeconds}=costs[tool];
    assert.ok(Number.isFinite(authorSeconds) && authorSeconds>0);
    assert.ok(Number.isFinite(maintenanceSeconds) && maintenanceSeconds>=0);
    report[tool]={correct:0,reviewSeconds:0,authorSeconds,maintenanceSeconds,readings:[]};
  }
  for (const [r,person] of participants.entries()) {
    const rows=load(person+"/responses");
    assert.equal(rows.length,12);
    for (const [j,{item,tool}] of plans[r].entries()) {
      const {id,decision,explanation,seconds}=rows[j];
      const mark=marks[r*12+j];
      assert.equal(id,String(j+1).padStart(2,"0"));
      assert.deepEqual([mark.person,mark.id,mark.tool,mark.expected],[person,id,tool,item.answer]);
      assert.ok(["safe","bug","unsure"].includes(decision) && typeof explanation==="string");
      assert.ok(Number.isFinite(seconds) && seconds>0);
      assert.equal(typeof mark.explanationCorrect,"boolean");
      const correct=!!(decision===item.answer && explanation.trim() && mark.explanationCorrect);
      report[tool].correct+=Number(correct);
      report[tool].reviewSeconds+=seconds;
      report[tool].readings.push({person,id,seconds,correct});
    }
  }
  for (const result of Object.values(report))
    result.total=result.reviewSeconds+result.authorSeconds+result.maintenanceSeconds;
  const {gamma,ts}=report;
  report.met=passes(gamma,ts);
  console.log(JSON.stringify(report,null,2));
}

// Check both sides of each edit before distributing the packets. Reuse
// the existing independent stock examples for the in-memory TS transition.
async function check() {
  // Boundary arithmetic only. These are not observations.
  const ref={total:100,correct:29};
  assert.equal(passes({total:50,correct:32},ref),false);
  assert.equal(passes({total:101,correct:33},ref),true);
  assert.equal(passes({total:80,correct:33},{...ref,correct:32}),true);
  assert.equal(passes({total:81,correct:33},{...ref,correct:30}),false);
  const dir=trial("matching");
  for (const topic of topics) {
    for(const item of [null,...items.filter(q=>q.topic===topic)]) {
      const out=folder(dir,topic,item?String(item.i):"original");
      const source=t=>item?edit(base(topic,t),...item[t]):base(topic,t);
      const file=join(out,"program.ts");
      save(file,source("ts"));
      const ts=await import(pathToFileURL(file));
      const app=await build(out,source("gamma"));
      if (topic==="search") {
        let failed=false;
        for (const xs of [[],[1],[2],[1,2],[1,2,2,3],[0,3,3,5]]) for (const key of [0,1,2,3,4,5,6]) {
          const result=ts.lowerBound(xs,key);
          assert.equal(app.lowerBound(xs,key),result);
          failed ||= result!==xs.filter(n=>n<key).length;
        }
        assert.equal(failed,item?.answer==="bug");
      } else {
        const books=new Map();
        function update(id,state) { books.set(id,state);return {state}; }
        const event=kind=>(id,e)=>update(id,ts.step(books.get(id),{kind,...e}));
        const client={create:(id,{initial})=>update(id,ts.start(initial)),reserve:event("Reserve"),
          cancel:event("Cancel"),fulfil:event("Fulfil"),close(){}};
        const left=await judge(app,out);
        const right=await judge({createWarehouse:()=>client,warehouseViews:{v1:s=>s}},out);
        assert.deepEqual(right,left);
        assert.equal(left.failures.length>0,item?.answer==="bug");
      }
    }
  }
  console.log("12 matched edits checked on both implementations. 6 balanced schedules. No human scores.");
}

const [action,directory]=process.argv.slice(2);
if (action==="check") await check();
else if (action==="prepare") prepare();
else if (action==="pack" && directory) pack(resolve(directory));
else if (action==="score" && directory) score(resolve(directory));
else throw new Error("Use check, prepare, pack AUTHOR_DIR or score REVIEW_DIR");

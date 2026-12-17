// Rebuild a timing argument from ordinary code and proposed numbers.
// No saved query, verdict, route list or edge is accepted as a proof.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { inductionPlan } from "../../../compiler/bin/model/induction.mjs";
import { and, or } from "../../../compiler/bin/model/induction-logic.mjs";
import { hash, json, methodOf } from "../../../compiler/bin/model/load.mjs";
import { solve } from "../../../compiler/bin/model/source-prefix.mjs";
import { program } from "../../../compiler/bin/model/upgrade-store.mjs";
import { audit } from "./audit.mjs";

const compiler = resolve(import.meta.dirname,"../../../compiler/bin/gamma");
const pin = "8d94a1346e3b4fd2fe12bc019551597c00e99b814dbc823a02068aed50be9f2e";
const natural = n=>Number.isSafeInteger(n) && n>=0;
const positive = n=>natural(n) && n>0;
const dump = value=>JSON.stringify(value,null,2)+"\n";

// Only unique, private, non-deferred timers armed on every entry can
// contribute a delay. Check the executable separately from the proposal.
function timers(plan,machine,row) {
  const states = Object.entries(machine.source.states), delays = new Map();
  for (const {state,event,delayMs} of row.timers) {
    const alarm = {state,event,delayMs};
    assert.ok(positive(delayMs) && !delays.has(event),"Invalid timer credit");
    assert.deepEqual(plan.timers.filter(t=>t.state===state || t.event===event),[alarm],"Timer declaration changed");
    assert.deepEqual(plan.entryTimers.filter(t=>t.state===state || t.event===event),[alarm],"Entry differs");
    assert.deepEqual(states.filter(([,s])=>s.timer===event).map(([k])=>k),[state]);
    assert.ok(machine.inputs.timers.has(event) && !machine.inputs.events.has(event) &&
      !plan.callers.includes(event) && states.every(([,s])=>!s.defer.includes(event)),"Timer can be replayed");
    delays.set(event,alarm);
  }
  return delays;
}

// The report supplies candidate saved fields. Recheck all of them on
// every route. Directly compare the later decision clock with the FIRST
// cutoff, even if the method or lane is issued only conditionally.
function guards(plan,steps,live,copies,row,measure) {
  const first = [], bad = [], fresh = new Set([null]);
  for (const state of fresh)
    for (const {h,r,s} of steps) if (h.from===state && s?.when!=="true") fresh.add(r.to);
  const equal = (a,b)=>{ assert.ok(a && b,"Missing date"); return "(= "+a+" "+b+")"; };
  function saved(tag,vars,deadline) {
    const shape = plan.states.find(x=>x.tag===tag).shape;
    return and((copies.get(tag) ?? []).map(k=>{
      assert.ok(Object.hasOwn(shape,k) && shape[k]==="Instant" && !k.includes("#"),"Not an unconditional date");
      return equal(vars[k],deadline);
    }));
  }
  for (const {h,r,s} of steps) {
    const onRoute = [h.domain,r.when];
    if (s) assert.ok(s.when && h.vars.now && s.safeUntil,"Missing send condition or date");
    if (s && fresh.has(h.from)) {
      const cutoff = "(+ "+h.vars.now+" "+row.offsetMs+")";
      const cond = and([...onRoute,s.when]);
      first.push(cond);
      bad.push(and([cond,"(not "+and([equal(s.safeUntil,cutoff),saved(r.to,r.updates,cutoff)])+")"]));
    }
    if (live.has(h.from)) {
      const before = [...onRoute,saved(h.from,h.vars,"origin")];
      bad.push(and([...before,"(not "+saved(r.to,r.updates,"origin")+")"]));
      if (s) {
        // A late command may still be queued. A handoff uses the strict
        // runner gate even when the program omits every expiry guard.
        const required = [equal(s.safeUntil,"origin")];
        if (measure==="queued") required.push("("+(row.inclusive?"<=":"<")+" "+h.vars.now+" origin)");
        bad.push(and([...before,s.when,"(not "+and(required)+")"]));
      }
    }
  }
  const query = plan.smt+"\n(declare-const origin Int)\n"+[first,bad].map(xs=>
    "(push 1)\n(assert "+or(xs)+")\n(check-sat)\n(pop 1)\n").join("");
  assert.equal(solve(query,{bytes:8 << 20}),"sat\nunsat","Could not prove the first date and all later guards");
  return query;
}

function collect(plan,machine,cutoffs,row,measure) {
  const {operation,offsetMs,spacingMs,upperBound,entryLowerMs} = row;
  const inclusive = measure==="queued" && row.inclusive;
  assert.ok([offsetMs,spacingMs,upperBound].every(positive) && typeof inclusive==="boolean","Invalid claim");
  const [window,other] = cutoffs.windows.rows.filter(w=>w.operation===operation);
  assert.ok(window && !other && window.offsetMs===offsetMs,"Need a single window proposal");
  const copies = new Map(window.copies.map(c=>[c.state,c.fields]));
  const delays = timers(plan,machine,row);
  const tags = [null,...plan.states.map(s=>s.tag)];
  assert.equal(new Set(tags).size,tags.length);
  const live = new Set(Object.keys(entryLowerMs));
  for (const tag of live) assert.ok(tags.includes(tag) && natural(entryLowerMs[tag]),"Invalid entry credit");
  const steps = [], edges = [];
  for (const h of plan.handlers) for (const r of h.routes) {
    const [s,extra] = r.sends.filter(x=>methodOf(x.operation)===operation);
    assert.ok(!extra && (!s || (s.kind==="write" && r.entered)),"Need at most one issue, on entry");
    assert.ok(tags.includes(h.from) && tags.indexOf(r.to)>0,"Unknown state");
    steps.push({h,r,s});
    if (!r.entered) { assert.equal(h.from,r.to); continue; }
    const alarm = delays.get(h.event);
    const delay = alarm?.state===h.from ? alarm.delayMs : 0;
    edges.push({from:tags.indexOf(h.from),to:tags.indexOf(r.to),delay,sends:!!s,line:r.line,event:h.event});
  }
  assert.ok(edges.some(e=>e.sends) && edges.length<=1024 && tags.length<=97,"Missing or oversized graph");
  const query = guards(plan,steps,live,copies,row,measure);
  return {query,graph:{operation,measure,offsetMs,inclusive,spacingMs,upperBound,tags,edges,entryLowerMs,
    timers:[...delays.values()],copies:window.copies}};
}

function instance(g,i) {
  const lines = g.edges.map(e=>"⟨"+[e.from,e.to,e.delay,e.sends].join(", ")+ "⟩");
  const table = (name,type,fallback,fn)=>"private def "+name+i+" : Nat → "+type+"\n"+
    g.tags.flatMap((tag,k)=>Object.hasOwn(g.entryLowerMs,tag) && tag!==null ?
      ["  | "+k+" => "+fn(g.entryLowerMs[tag])+"\n"] : []).join("")+"  | _ => "+fallback+"\n";
  const name = g.measure+i;
  const theorem = g.measure==="queued" ?
    "theorem "+name+" {s age retries : Nat} (path : Run plan"+i+" s age retries) : retries + 1 ≤ "+g.upperBound+" :=\n"+
    "  (counted (cap := "+g.upperBound+") (by decide) (by decide) (by decide) path).2.2" :
    "theorem "+name+" {s age n : Nat} (path : Handoffs plan"+i+" s age n) : n ≤ "+g.upperBound+" :=\n"+
    "  eligible (cap := "+g.upperBound+") rfl (by decide) (by decide) (by decide) path";
  const code = table("live","Bool",false,()=>true)+table("credit","Nat",0,n=>n)+
    "def plan"+i+" : Plan :=\n  ⟨["+lines.join(",\n    ")+"],\n   live"+i+", credit"+i+", "+
    [g.spacingMs,g.offsetMs,g.inclusive].join(", ")+"⟩\n"+
    theorem+"\n#print axioms "+name+"\n";
  return {code,name};
}

export async function prove(file,cutoffs,out) {
  const digest = cutoffs?.program?.digest;
  const proposals = [];
  for (const [measure,group] of [["queued",cutoffs?.elapsed],["handoffs",cutoffs?.eligible]]) {
    if (!group) continue;
    assert.equal(group.digest,digest,"Stale clock proposal");
    const {rows} = group;
    assert.ok(rows.length<=12 && new Set(rows.map(r=>r.operation)).size===rows.length,"Ambiguous or oversized proposal");
    for (const row of rows) proposals.push({row,measure});
  }
  assert.ok(digest && proposals.length>0,"Need a clock bound in this review");
  const plan = inductionPlan(compiler,file,digest);
  const p = await program(compiler,file);
  assert.ok(p.info.digest===digest && !p.machine.local,"Need the same standalone program");
  const template = readFileSync(join(import.meta.dirname,"Elapsed.lean.in"),"utf8");
  assert.equal(hash(template),pin,"Review changes to the elapsed-time theorem");
  mkdirSync(out);
  const requests = [], examples = [];
  for (const [i,{row,measure}] of proposals.entries()) {
    const {graph,query} = collect(plan,p.machine,cutoffs,row,measure);
    const data = dump(graph);
    writeFileSync(join(out,"graph-"+i+".json"),data);
    writeFileSync(join(out,"dates-"+i+".smt2"),query);
    const {code,name} = instance(graph,i);
    examples.push(code);
    requests.push({operation:row.operation,measure,upperBound:row.upperBound,theorem:name,edges:graph.edges.length,
      graph:hash(data),dates:hash(query)});
  }
  const code = template.replace("/- INSTANCES -/",examples.join("\n"));
  const proof = audit(out,"Elapsed.lean",code,requests.map(r=>r.theorem),pin);
  const result = {digest,requests,...proof,
    scope:"All finite entry paths from a first queue in a fresh instance. Trusts the compiler projection, extraction, Z3, nondecreasing millisecond clocks across restarts and private durable timers. Queue bounds include expired or cancelled writes. Handoff bounds count distinct attempts with a strict dispatch gate sampled no earlier than queue time. No delivery, tightness or recipient claim."};
  writeFileSync(join(out,"report.json"),dump(result));
  return result;
}

if (resolve(process.argv[1])===import.meta.filename) {
  assert.equal(process.argv.length,5,"usage: node elapsed.mjs PROGRAM REVIEW_JSON NEW_DIR");
  const [, , file,review,out] = process.argv;
  const result = await prove(file,json(review).evidence?.currentCutoffs,out);
  for (const r of result.requests) console.log(r.theorem,"·",r.operation,"at most",r.upperBound,r.measure);
  console.log(result.scope);
}

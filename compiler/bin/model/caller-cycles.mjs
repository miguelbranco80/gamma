// Changing state can still leave *every* route to completion closed.
// Look for a real round trip and an exit on another start. Prove the
// difference using only immutable inputs. Saved data stays arbitrary.
import { relates } from "./caller-relations.mjs";
import { numeric,or } from "./induction-logic.mjs";
import { observed } from "./invariant-samples.mjs";
import { hash,same } from "./load.mjs";

const read=({context},key)=>observed({start:context},key);
const key=(group,condition)=>JSON.stringify([[...group].sort(),condition]);

export function cycleMatches({tags,condition:f},before) {
  return tags.includes(before.state.tag) && (f.key?read(before,f.key)===f.value:relates(f,before));
}

function* conditions(plan,before,outside) {
  const keys=Object.keys(plan.context).filter(k=>!k.includes("#") && k.startsWith("start.")).slice(0,12);
  for (const [i,a] of keys.entries()) {
    const type=plan.context[a];
    if (type==="Bool") {
      const value=read(before,a);
      if (typeof value==="boolean" && read(outside,a)===!value) yield {key:a,equal:true,term:String(value),value};
    }
    for (const b of keys.slice(i+1)) {
      const ordered=numeric(type) && numeric(plan.context[b]);
      if (!ordered && !(type===plan.context[b] && ["String","Bool"].includes(type))) continue;
      for (const op of ordered?["!=","<=",">=","<",">","=="]:["!=","=="]) {
        const rule={a,b,op};
        if (relates(rule,before) && !relates(rule,outside)) yield rule;
      }
    }
  }
}

function prove(models,group,sample,exit,choices,tested) {
  const {ask}=models[0], pending=[];
  let bytes=models[0].bytes;
  function query(condition) {
    const qs=models.map(m=>m.questions([condition],undefined,group));
    return {active:qs.flatMap(q=>q.active),bad:or(qs.flatMap(q=>q.violations))};
  }
  for (const condition of choices) {
    const {bad}=query(condition);
    bytes-=bad.length+64;
    if (bytes<0) break;
    pending.push({condition,bad});
    tested.add(key(group,condition));
  }
  if (!pending.length) return;
  const {answers:results}=ask(pending.map(q=>q.bad));
  for (const [i,{condition}] of pending.entries()) {
    if (results[i]!=="unsat") continue;
    const {active,bad}=query(condition);
    const callers=models.flatMap(m=>m.handlers.map(h=>h.from+"."+h.event));
    const {script,answers}=ask([...active,bad],
      "; One assignment per caller ("+callers.join(", ")+") (sat).\n"+
      "; Any call leaving the group, queuing work or breaking the condition (unsat).\n");
    if (answers.at(-1)!=="unsat" || answers.slice(0,-1).includes("unsat")) continue;
    return {condition,callers,tags:[...group],sample,exit,script,proof:{digest:hash(script),expected:answers},
      scope:"Conditional on already being idle in one of these states. Other matching starts may never get there. Calls may still update saved data or emit notifications."};
  }
}

export async function callerCycle(plan,edges,witness,model) {
  if (!Object.keys(plan.context).length) return;
  const tested=new Set();
  for (const edge of edges) {
    if (!edge.idle || edge.path.length<3 || !edges.some(e=>e.tag===edge.to && e.idle && same(e.before.context,edge.before.context))) continue;
    const sample=await witness(edge,[edge.path],false,true);
    const group=new Set(sample?.cycle);
    if (group.size<2 || group.size>4) continue;
    const models=[...group].map(model);
    // Entering a different state can arm its timer. Leave all timed
    // groups out until destination timers are modeled explicitly.
    if (models.some(m=>m.timer)) continue;
    for (const other of edges) {
      if (!group.has(other.tag) || group.has(other.to) || same(other.before.context,sample.before.context)) continue;
      const choices=[...conditions(plan,sample.before,other.before)].filter(f=>!tested.has(key(group,f)));
      if (!choices.length) continue;
      const exit=await witness(other,[other.path],false);
      if (!exit || group.has(exit.after.state.tag) || !same(exit.before.context,other.before.context)) continue;
      const proof=prove(models,group,sample,exit,choices,tested);
      if (proof) return proof;
    }
  }
}

export function cycleLines({condition:f,sample,exit}) {
  const opposite={"!=":"==","==":"!=","<":">=",">":"<=","<=":">",">=":"<"};
  const print=op=>f.a+" "+(op==="!="?"≠":op==="=="?"=":op)+" "+f.b;
  const when=f.key?f.key+" = "+f.value:print(f.op);
  const other=f.key?f.key+" = "+!f.value:print(opposite[f.op]);
  return ["SQLite went "+[...sample.cycle,sample.after.state.tag].join(" → ")+" with "+when+".",
    "From any such idle wait, no series of calls can leave these states, queue a request or set a timer.",
    "In one run with "+other+", "+exit.trace.at(-1).event+" entered "+exit.after.state.tag+"."];
}

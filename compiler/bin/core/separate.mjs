// Counterexample-guided predicate abstraction. A failed replay is never
// grounds to remove a path. Ask for a sequence of separating predicates,
// recheck every implication and observe the predicates on *all* edges.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { and } from "../model/induction-logic.mjs";
import { hash,requireThat,same } from "../model/load.mjs";
import { rowFilter } from "./finite.mjs";
import { samplePath } from "./counts.mjs";
import { eq,not } from "./graph.mjs";
import { pathClauses,suggest } from "./horn.mjs";
import { decode,instantiate } from "./predicates.mjs";
import { premise,queries } from "./proof.mjs";
import { turns } from "./routes.mjs";

function replayClock(step,table) {
  requireThat(step.pre["@sample"] && table.shape.deferred.some(([,event])=>event === step.h.event),
    "Invalid transaction replay");
  return eq(step.pre["@sample"],step.h.vars.now);
}

// An ordinary caller can still take every row. A nested decision
// cannot sample a new clock. Only an independently checked unsat answer
// excludes an individual row from Replay, never from Caller.
export function replayScope(unit,table,out) {
  const steps = new Map(unit.model.steps.map(s=>[s.id,s]));
  const filter = rowFilter(unit,table);
  requireThat(unit.model.steps.every(s=>s.post["@sample"] === s.h.vars.now && s.h.vars.now),
    "Previous sample is not updated on every decision");
  const jobs = [], candidates = [];
  for (const [i,m] of table.moves.entries()) {
    if (!table.shape.deferred.some(([,event])=>event === m.event)) continue;
    const s = steps.get(m.edge);
    candidates.push(i+1);
    jobs.push({id:"same-sample/"+(i+1),term:and([premise(unit.model,s.node),s.guard,
      filter({row:i+1,edge:m.edge}),replayClock(s,table)])});
  }
  const {answers,proof} = queries(unit.model.header,jobs,"same-sample",out);
  const excluded = candidates.filter((_,i)=>answers[i] === "unsat");
  return {proof,excluded};
}

function conditions(unit,table,rows,replays) {
  const {model} = unit;
  const steps = new Map(model.steps.map(s=>[s.id,s]));
  const filter = rowFilter(unit,table);
  let pc = 0;
  requireThat(rows.length >= 2 && rows.length <= 24,"Unsupported path length");
  requireThat(replays.every(i=>Number.isInteger(i) && i>0 && i<rows.length),"Invalid replay offset");
  return rows.map((row,i)=>{
    const move = table.moves[row-1];
    requireThat(move && move.from === pc,"Disconnected decision prefix");
    pc = move.to;
    const step = steps.get(move.edge);
    // No sample values, chosen clock order, retry budgets or fairness
    // constraints. These implications range over the decision relation.
    const condition = and([premise(model,step.node),step.guard,filter({row,edge:move.edge}),
      ...(replays.includes(i) ? [replayClock(step,table)] : [])]);
    return {step,condition};
  });
}

// I_0 = true, I_n = false. Each condition has its own fresh inputs.
// I_i(pre) AND Step_i AND Row_i implies I_(i+1)(post).
export function checkCuts(unit,table,rows,cuts,out,name="separation",replays=[]) {
  const path = conditions(unit,table,rows,replays);
  requireThat(cuts.length === path.length-1,"Wrong number of cut predicates");
  const jobs = path.map(({step,condition},i)=>{
    const before = i === 0 ? "true" : instantiate(cuts[i-1],step.pre);
    const after = i === cuts.length ? "false" : instantiate(cuts[i],step.post);
    return {id:"cut/"+i,term:and([before,condition,not(after)])};
  });
  const {answers,proof} = queries(unit.model.header,jobs,name,out);
  requireThat(answers.every(a=>a === "unsat"),"Invalid path separator at cut "+answers.findIndex(a=>a!=="unsat"));
  return proof;
}

export function separate(unit,table,rows,out,name="separation",replays=[]) {
  const record = {rows,...(replays.length && {replays})};
  try {
    const path = conditions(unit,table,rows,replays);
    const {script,signatures} = pathClauses(unit.model,path);
    record.search = {digest:hash(script)};
    if (out) {
      record.search.file = name+"-search.smt2";
      writeFileSync(join(out,record.search.file),script,{flag:"wx"});
    }
    const {answer,interpretation} = suggest(script);
    record.search.answer = answer;
    if (answer !== "sat") return record;
    const predicates = decode(signatures,interpretation);
    const cuts = path.slice(0,-1).map((_,i)=>predicates.get(i) ?? "true");
    record.cuts = cuts;
    record.proof = checkCuts(unit,table,rows,cuts,out,name,replays);
    const splits = [...(table.shape.splits ?? [])];
    for (const [i,test] of cuts.entries()) {
      const tag = path[i].step.r.to;
      if (["false","true"].includes(test) || splits.some(p=>p.tag === tag && same(p.test,test))) continue;
      splits.push({tag,test});
    }
    requireThat(splits.length > (table.shape.splits?.length ?? 0),"No new separating predicates");
    requireThat(splits.length <= 16,"Predicate budget exceeded");
    record.splits = splits;
  } catch (e) { record.reason = e.message.slice(0,240); }
  return record;
}

// After forgetting only the added partitions, recover every original
// state and decision, including their marks. There must be no consistent
// sequence of refined states that still realizes the impossible word.
export function refinement(base,next,rows,replays=[],excluded=[]) {
  const {fields,splits=[],...original} = base.shape;
  const {fields:extended,splits:added,...shape} = next.shape;
  requireThat(same(original,shape) && same(fields,extended.slice(0,fields.length)) &&
    added?.length > splits.length && same(splits,added.slice(0,splits.length)) &&
    same(extended.slice(fields.length),added.slice(splits.length).map((_,i)=>"split/"+(i+splits.length))),
    "Changed observation vocabulary");
  const states = new Map(base.states.map((s,i)=>[JSON.stringify(s),i+1]));
  const moves = new Map(base.moves.map((m,i)=>[JSON.stringify(m),i+1]));
  const project = [0,...next.states.map(({tag,values})=>{
    const old = states.get(JSON.stringify({tag,values:values.filter(k=>fields.includes(k))}));
    requireThat(old,"Refined to an unknown state");
    return old;
  })];
  requireThat(new Set(project).size === states.size+1,"Lost a state during refinement");
  const alternatives = new Map();
  for (const [i,m] of next.moves.entries()) {
    const row = moves.get(JSON.stringify({...m,from:project[m.from],to:project[m.to]}));
    requireThat(row,"Refined to an unknown decision");
    if (!alternatives.has(row)) alternatives.set(row,[]);
    alternatives.get(row).push({...m,index:i+1});
  }
  requireThat(alternatives.size === moves.size,"Lost a decision during refinement");
  let positions = new Set([0]);
  for (const [i,row] of rows.entries()) {
    const choices = alternatives.get(row);
    requireThat(choices && base.moves[row-1].from === (i ? base.moves[rows[i-1]-1].to : 0),
      "Ill-formed refinement witness");
    positions = new Set(choices.filter(m=>positions.has(m.from) &&
      (!replays.includes(i) || !excluded.includes(m.index))).map(m=>m.to));
    if (!positions.size) return {firstExcluded:i+1,states:states.size,rows:moves.size};
  }
  throw Error("Refined model can still take the entire infeasible prefix");
}

export function separateGuide(unit,table,guide,out,name) {
  const replays = guide.flatMap((d,i)=>d.queuedAt === undefined ? [] : [i]);
  return separate(unit,table,guide.map(d=>d.row),out,name,replays);
}

export function propose(unit,g,{results,transactions=[],bounds},out,prior) {
  const checked = new Set(), attempts = [], candidates = [];
  for (const result of results) {
    if (!result.trace || result.trace.length > 8192) continue;
    const {prefix,period} = turns(g,result,1);
    if (prefix+period > 24 || !period && prefix < 2) continue;
    // A short demonstration can succeed even when a longer repetition
    // is impossible. Search for a contradiction beyond the replay.
    const count = period ? Math.min(12,Math.floor((24-prefix)/period),Math.floor(8192/result.trace.length)) : 1;
    const {guide} = turns(g,result,count);
    candidates.push({claim:result.key,count,guide});
  }
  for (const r of transactions) if (r.status === "unresolved" && r.guide.length <= 24)
    candidates.push({claim:"group-"+r.index,count:1,guide:r.guide});
  for (const r of bounds) if (r.status === "cycle") {
    const {rows,count} = samplePath(r,24);
    if (count) candidates.push({claim:"count/"+r.operation,count,guide:rows.map(row=>({row}))});
  }
  // One unresolved response can have many distinct infeasible paths.
  // Let other questions try a split before giving it another round.
  const used = new Map();
  for (const pass of prior) for (const a of pass.separation)
    if (a.splits) used.set(a.claim,(used.get(a.claim) ?? 0)+1);
  candidates.sort((a,b)=>(used.get(a.claim) ?? 0)-(used.get(b.claim) ?? 0));
  for (const {claim,count,guide} of candidates) {
    const key = JSON.stringify(guide.map(r=>[r.row,r.queuedAt !== undefined]));
    if (checked.has(key)) continue;
    checked.add(key);
    const record = separateGuide(unit,g.table,guide,out,"separation-"+attempts.length);
    attempts.push({claim,count,...record});
    if (record.splits || attempts.length >= 8) break;
  }
  return attempts;
}

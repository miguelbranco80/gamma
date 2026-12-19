// Counterexample-guided predicate abstraction. A failed replay is never
// grounds to remove a path. Ask for a sequence of separating predicates,
// recheck every implication and observe the predicates on *all* edges.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { and } from "../model/induction-logic.mjs";
import { hash,requireThat,same } from "../model/load.mjs";
import { rowFilter } from "./finite.mjs";
import { not } from "./graph.mjs";
import { pathClauses,suggest } from "./horn.mjs";
import { decode,instantiate } from "./predicates.mjs";
import { premise,queries } from "./proof.mjs";
import { turns } from "./routes.mjs";

function conditions(unit,table,rows) {
  const {model} = unit;
  const steps = new Map(model.steps.map(s=>[s.id,s]));
  const filter = rowFilter(unit,table);
  let pc = 0;
  requireThat(rows.length >= 2 && rows.length <= 24,"Unsupported path length");
  return rows.map(row=>{
    const move = table.moves[row-1];
    requireThat(move && move.from === pc,"Disconnected decision prefix");
    pc = move.to;
    const step = steps.get(move.edge);
    // No sample values, chosen clock order, retry budgets or fairness
    // constraints. These implications range over the decision relation.
    const condition = and([premise(model,step.node),step.guard,filter({row,edge:move.edge})]);
    return {step,condition};
  });
}

// I_0 = true, I_n = false. Each condition has its own fresh inputs.
// I_i(pre) AND Step_i AND Row_i implies I_(i+1)(post).
export function checkCuts(unit,table,rows,cuts,out,name="separation") {
  const path = conditions(unit,table,rows);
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

export function separate(unit,table,rows,out,name="separation") {
  const record = {rows};
  try {
    const path = conditions(unit,table,rows);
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
    record.proof = checkCuts(unit,table,rows,cuts,out,name);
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
export function refinement(base,next,rows) {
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
  for (const m of next.moves) {
    const row = moves.get(JSON.stringify({...m,from:project[m.from],to:project[m.to]}));
    requireThat(row,"Refined to an unknown decision");
    if (!alternatives.has(row)) alternatives.set(row,[]);
    alternatives.get(row).push(m);
  }
  requireThat(alternatives.size === moves.size,"Lost a decision during refinement");
  let positions = new Set([0]);
  for (const [i,row] of rows.entries()) {
    const choices = alternatives.get(row);
    requireThat(choices && base.moves[row-1].from === (i ? base.moves[rows[i-1]-1].to : 0),
      "Ill-formed refinement witness");
    positions = new Set(choices.filter(m=>positions.has(m.from)).map(m=>m.to));
    if (!positions.size) return {firstExcluded:i+1,states:states.size,rows:moves.size};
  }
  throw Error("Refined model can still take the entire infeasible prefix");
}

export function propose(unit,g,results,out) {
  const checked = new Set(), attempts = [];
  for (const result of results) {
    if (!result.trace || result.trace.length > 8192) continue;
    const {prefix,period} = turns(g,result,1);
    if (prefix+period > 24 || !period && prefix < 2) continue;
    // A short demonstration can succeed even when a longer repetition
    // is impossible. Search for a contradiction beyond the replay.
    const count = period ? Math.min(12,Math.floor((24-prefix)/period),Math.floor(8192/result.trace.length)) : 1;
    const rows = turns(g,result,count).guide.map(r=>r.row);
    const key = JSON.stringify(rows);
    if (checked.has(key)) continue;
    checked.add(key);
    const record = separate(unit,g.table,rows,out,"separation-"+attempts.length);
    attempts.push({claim:result.key,count,...record});
    if (record.splits || attempts.length >= 4) break;
  }
  return attempts;
}

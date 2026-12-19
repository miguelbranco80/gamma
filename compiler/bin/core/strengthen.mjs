// The Horn solver proposes. Only fresh entry/preservation and implication
// queries on the ordinary graph can change an answer.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { hash, requireThat,same } from "../model/load.mjs";
import { clauses,suggest } from "./horn.mjs";
import { decode,instantiate } from "./predicates.mjs";
import { verifyInvariants } from "./proof.mjs";
import { solve } from "./questions.mjs";

function search(model,targets,attempts,out) {
  const log = {targets:targets.map(q=>q.id)};
  attempts.push(log);
  let input;
  try {
    input = clauses(model,targets);
    log.digest = hash(input.script);
  } catch (e) {
    log.reason = e.message;
    return;
  }
  if (out) {
    log.file = "search-"+attempts.length+".smt2";
    writeFileSync(join(out,log.file),input.script,{flag:"wx"});
  }
  try {
    const {answer,interpretation} = suggest(input.script);
    log.answer = answer;
    if (answer !== "sat") return;
    const predicates = decode(input.signatures,interpretation);
    log.proposed = Object.fromEntries(predicates);
    if (predicates.size) return {name:"Horn "+attempts.length,predicates};
  } catch (e) {
    log.reason = e.message;
  }
}

export function certifyPredicates(model,observer,proposals,out) {
  // No new registers, assumptions, guards, questions or update steps.
  const withFacts = {...observer,facts:state=>{
    const extra = [];
    for (const {name,predicates} of proposals) if (predicates.has(state.tag))
      extra.push({name,test:v=>instantiate(predicates.get(state.tag),v)});
    return [...observer.facts(state),...extra];
  }};
  const proposed = structuredClone(model.states);
  for (const {name,predicates} of proposals) for (const tag of predicates.keys())
    proposed.get(tag).facts.push({a:"?"+name,op:"==",b:true});
  return verifyInvariants(model.graph,withFacts,proposed,out,"stronger-");
}

function obligations(qs) {
  return qs.map(q=>[q.id,q.quantifier,q.cases.map(c=>[c.node.index,c.step?.id,c.at,c.good])]);
}

export function strengthen(model,observer,qs,rows,inventory,out) {
  const targets = qs.filter((q,i)=>q.quantifier === "every" && rows[i].status === "possible");
  if (!targets.length) return {};
  // Separate the intrinsic safety checks from patterns of observable
  // behavior. A reachable change of value can defeat a joint query even
  // when every calculation is safe. Bound speculative work per program.
  const queue = [targets.filter(q=>q.point),targets.filter(q=>!q.point)].filter(g=>g.length);
  const attempts = [], proposals = [];
  const discovery = {attempts,accepted:false};
  while (queue.length && attempts.length < 4) {
    const group = queue.shift();
    const candidate = search(model,group,attempts,out);
    if (candidate) proposals.push(candidate);
    if (attempts.at(-1).answer === "unsat" && group.length > 1) {
      const mid = Math.floor(group.length/2);
      queue.push(group.slice(0,mid),group.slice(mid));
    }
  }
  if (!proposals.length) return {discovery};
  try {
    const checked = certifyPredicates(model,observer,proposals,out);
    const fresh = inventory(checked.model,observer);
    requireThat(checked.model.header === model.header && same(obligations(qs),obligations(fresh)),
      "Strengthening changed the problem");
    const next = solve(checked.model,fresh,out,"stronger-");
    const changes = [];
    for (const [i,q] of next.rows.entries()) {
      const old = rows[i];
      requireThat(old.id === q.id,"Changed question in strengthened check");
      requireThat(old.trigger !== "sat" || q.trigger !== "unknown","Lost trigger at "+q.id);
      if (old.status === q.status) continue;
      requireThat(["proved","excluded"].includes(q.status) && old.status !== "excluded",
        "Inconclusive strengthened check at "+q.id);
      changes.push({id:q.id,from:old.status,to:q.status});
    }
    discovery.accepted = true;
    discovery.changes = changes;
    return {discovery,model:checked.model,qs:fresh,rows:next.rows,proofs:{induction:checked.proof,...next.proofs}};
  } catch (e) {
    discovery.reason = e.message;
    return {discovery};
  }
}

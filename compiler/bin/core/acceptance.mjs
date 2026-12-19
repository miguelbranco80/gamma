// Can a new guard refuse earlier work? First range over typed wire
// values. Then use the previous decisions and, for a local answer, an
// identified peer. These are different claims even when both succeed.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { and } from "../model/induction-logic.mjs";
import { requireThat,same } from "../model/load.mjs";
import { batch } from "./batch.mjs";
import { apply,declaration,requests } from "./exchange.mjs";
import { not } from "./graph.mjs";
import { together } from "./observe.mjs";
import { prove,queries } from "./proof.mjs";
import { solve } from "./questions.mjs";
import { declarations,present } from "./text.mjs";

const route = ({operation,reply})=>operation+(reply ? "/"+reply : "");
const pass = q=>q.status === "proved" && q.trigger === "sat";

// A reply check assumes the request passes both builds. Compare request
// admission separately. No predicate on the reply can authorize its own
// use. Fields are shared by wire path, literals by value.
function implication(before,after,index) {
  const a = before?.predicate, b = after.predicate;
  const inputs = new Map();
  let header = "";
  for (const p of [a,b]) for (const {field,type} of p?.inputs ?? []) {
    if (inputs.has(field)) {
      requireThat(inputs.get(field).type === type,"Incompatible guard input "+field);
      continue;
    }
    const name = "wire"+index+"_"+inputs.size;
    requireThat(["number","boolean","string"].includes(type),"Unknown scalar wire type");
    header += "(declare-const "+name+" "+(type === "boolean" ? "Bool" : "Int")+")\n";
    inputs.set(field,{type,name});
  }
  const values = Object.fromEntries([...inputs].map(([k,v])=>[k,v.name]));
  const dictionary = [...new Set([...(a?.strings ?? []),...b.strings])];
  const bind = p=>apply(p,values,dictionary,()=>{ throw Error("Missing guard operand"); });
  const next = bind(b);
  const reply = after.reply !== null;
  const prior = [next(present(b)),next(b.typed)];
  if (reply) prior.push(next(b.request));
  if (a) {
    const old = bind(a);
    prior.push(old(present(a)),old(a.request));
    if (reply) prior.push(old(a.answer));
  }
  const admitted = and(prior);
  const accepted = next(reply ? b.answer : b.request);
  return {header,admitted,lost:and([admitted,not(accepted)])};
}

export function wireInclusion(previous,current,out) {
  const old = new Map(previous.exchanges.entries.map(e=>[route(e),e]));
  const prior = new Map(previous.replySchema.operations.map(o=>[o.operation,o]));
  const rows = [], jobs = [];
  let header = declarations;
  for (const e of current.exchanges.entries) {
    const op = prior.get(e.operation);
    if (!e.names.length || !op || e.reply && !op.tags.includes(e.reply)) continue;
    const id = route(e), before = old.get(id);
    // A previously unguarded remote reply has no predicate entry.
    // The new typed domain overapproximates such old answers.
    requireThat(before || e.reply,"Missing earlier operation "+id);
    declaration(current,e.operation,e.reply);
    if (before) declaration(previous,e.operation,e.reply);
    const row = {id,operation:e.operation,reply:e.reply,rules:e.names,status:"open"};
    rows.push(row);
    if (!e.predicate || before?.names.length && !before.predicate) {
      row.reason = e.reason ?? before?.reason ?? "Missing guard expression";
      continue;
    }
    const check = implication(before,e,rows.length);
    header += check.header;
    row.offset = jobs.length;
    jobs.push({id:id+"/admitted",term:check.admitted},{id:id+"/lost",term:check.lost});
  }
  const {proof,answers} = queries(header,jobs,"wire",out);
  for (const row of rows) if (row.offset !== undefined) {
    const [trigger,lost] = answers.slice(row.offset,row.offset+2);
    row.trigger = trigger;
    row.status = trigger === "unsat" ? "excluded" : trigger !== "sat" ? "open" :
      lost === "unsat" ? "proved" : lost === "sat" ? "possible" : "open";
    delete row.offset;
  }
  return {rows,proof};
}

// Install new predicates only in passive observers. In particular,
// delivery and reachability must still use the old executable's gates.
function earlierProposals(previous,current,out) {
  const observed = {...previous,plan:{...previous.plan,exchanges:current.plan.exchanges}};
  const worker = !previous.plan.exchanges.task && previous.plan.replySchema.operations.some(o=>o.mode === "local");
  const observer = together(requests(observed),...(worker ? [batch(observed)] : []));
  const {model,proof} = prove(previous,observer,out);
  const guards = observer.questions(model).filter(q=>q.kind === "enforce");
  const {rows,proofs} = solve(model,guards,out);
  return {rows,proofs:{induction:proof,...proofs}};
}

function answersFrom(worker,current,out) {
  const dir = out && join(out,"peer");
  if (dir) mkdirSync(dir);
  const observer = batch(worker,current);
  const {model,proof} = prove(worker,observer,dir);
  const qs = observer.questions(model).filter(q=>q.id.startsWith("caller/") || q.kind === "batch");
  const {rows,proofs} = solve(model,qs,dir);
  return {program:worker.plan.digest,rows,proofs:{induction:proof,...proofs}};
}

function byRule(rows,route) {
  const matches = rows.filter(q=>q.kind === "enforce" && q.operation === route.operation && q.reply === route.reply);
  if (!same(matches.map(q=>q.label).sort(),[...route.rules].sort())) return [];
  return matches;
}

// A worker can justify a new caller-side answer rule only for an
// original ticket that also passes the caller's new request check.
// A remote service has no such implementation in this profile.
export function acceptance(previous,current,peer,out) {
  const wire = wireInclusion(previous.plan,current.plan,out);
  const sent = earlierProposals(previous,current,out);
  const prior = previous.plan.exchanges.entries, next = current.plan.exchanges.entries;
  const removed = prior.flatMap(e=>e.names.filter(name=>!next.some(n=>route(n) === route(e) && n.names.includes(name)))
    .map(name=>({id:route(e),name})));
  const local = current.plan.replySchema.operations.find(o=>o.mode === "local")?.operation;
  const linked = peer && local && current.plan.exchanges.task ? answersFrom(peer,current,out) : undefined;
  const checks = [];
  for (const row of wire.rows.toSorted((a,b)=>Number(!!a.reply)-Number(!!b.reply))) {
    const check = {id:row.id,rules:row.rules,wire:row.status};
    checks.push(check);
    const receive = row.reply && current.plan.exchanges.task && local === row.operation;
    let questions;
    if (receive) {
      if (linked) {
        const prefix = ["batch/capacity","batch/subject","batch/complete"];
        const answers = byRule(linked.rows,row);
        const queue = prefix.map(id=>linked.rows.find(q=>q.id === id));
        if (answers.length && queue.every(Boolean)) questions = [...answers,...queue];
      }
    } else questions = byRule(sent.rows,row);
    const routeCheck = checks.find(c=>c.id === row.operation);
    const request = row.reply && next.find(e=>e.operation === row.operation && !e.reply)?.names.length;
    const depends = request ? routeCheck?.status === "proved" : true;
    if (request) check.requires = row.operation;
    if (questions?.length) {
      check.proposals = questions.map(q=>q.id);
      check.source = receive ? "linked worker" : "previous decisions";
    }
    check.status = depends && (pass(row) || questions?.length && questions.every(pass)) ? "proved" : "open";
    if (!depends) check.reason = "Earlier request admission is open";
    else if (pass(row)) check.basis = "wire";
    else if (check.status === "proved") check.basis = check.source;
    else check.reason = receive && !peer ? "A local answer needs a linked worker" :
      row.reason ?? "Some admitted values may be rejected";
  }
  return {checks,removed,wire,sent,linked};
}

// One inventory for inspection, certification and replay. No fallback
// proof engine can omit questions it does not know how to answer.
import { basename } from "node:path";
import { hash,requireThat,same } from "../model/load.mjs";
import { batch } from "./batch.mjs";
import { commits } from "./commits.mjs";
import { copies } from "./copy.mjs";
import { requests } from "./exchange.mjs";
import { strengthen } from "./strengthen.mjs";
import { product } from "./graph.mjs";
import { loops } from "./loops.mjs";
import { inspect,qualify } from "./load.mjs";
import { issues,together } from "./observe.mjs";
import { policy } from "./policy.mjs";
import { prove,z3 } from "./proof.mjs";
import { describe,questions,solve } from "./questions.mjs";

function monitors(input,peer) {
  const {graph,windows,declarations} = input;
  const {plan} = graph;
  const list = [policy(graph,declarations),requests(graph),copies(graph)];
  if (input.checks.length) list.push(commits(graph,input.checks));
  const local = plan.replySchema.operations.some(o=>o.mode === "local");
  if (peer) requireThat(local && peer.graph.plan.exchanges.task !== plan.exchanges.task,
    "Expected one task and one worker for --peer");
  const queue = local && !plan.exchanges.task && batch(graph,peer?.graph);
  if (queue) list.push(queue);
  const writes = new Map(windows.map(w=>[w.operation,w.duration]));
  const emitted = new Set(graph.edges.flatMap(e=>e.r.sends.map(s=>s.operation)));
  for (const {operation,mode} of plan.replySchema.operations)
    if (mode === "write" && emitted.has(operation) && !writes.has(operation)) writes.set(operation,undefined);
  for (const [op,ms] of writes) list.push(issues(graph,op,ms));
  if (queue) for (const op of graph.world.remote) if (emitted.has(op))
    list.push(issues(graph,op,undefined,queue.segment));
  return together(...list);
}

function inventory(model,observer) {
  const qs = observer.questions(model);
  const {plan} = model.graph;
  for (const e of plan.exchanges.entries) for (const name of e.names) {
    const {operation,reply} = e;
    if (qs.some(q=>q.kind === "enforce" && q.operation === operation && q.reply === reply &&
      q.label === name && !q.id.startsWith("caller/"))) continue;
    // A caller rule has a separate implication on worker proposals when
    // linked. Here it describes the response of another participant.
    qs.push({id:"exchange/"+operation+"/"+name,label:name,kind:"enforce",operation,reply,quantifier:"every",
      cases:[],unsupported:e.reason ?? (reply ? "Checked on receipt. Sender compliance requires separate evidence" :
        "No supported outbound observation for this rule")});
  }
  return questions(model,qs);
}

export function structural(compiler,file,{policy,fixed=[]}={}) {
  const input = inspect(compiler,file,policy,fixed);
  const {graph,declarations,windows,policyDigest} = input;
  const {plan} = graph;
  if (plan.loops) {
    const report = {file:basename(file),role:"calculation",input:input.identity,program:plan.digest,
      policy:policyDigest,windows,declarations,functions:plan.loops.map(f=>f.name),questions:[]};
    return {input,report,file};
  }
  const {task} = plan.exchanges;
  const local = plan.replySchema.operations.find(o=>o.mode === "local");
  const role = local ? task ? "task" : "worker" : "standalone";
  const report = {
    file:basename(file),role,input:input.identity,program:plan.digest,policy:policyDigest,effects:plan.checkedEffects,
    declarations,windows,handlers:graph.nodes.length,transitions:graph.edges.length,sites:graph.sites.length,
    ...(input.checks.length && {commitChecks:input.checks}),
    gaps:plan.gaps,unsupportedInputs:graph.nodes.flatMap(n=>n.h.admission.filter(g=>g.test === null)
      .map(g=>({handler:n.index,path:g.path}))),questions:[]
  };
  return {input,report,file};
}

// Prepare *all* sites and their identities even if Z3 cannot start.
export function prepare(unit,peer) {
  const local = unit.report.role==="calculation";
  const observer = local ? null : monitors(unit.input,peer?.input);
  const qs = local ? loops(unit.input.graph.plan).qs : inventory(product(unit.input.graph,observer),observer);
  const {report} = unit;
  report.peer = peer?.report.program;
  report.questions = qs.map(q=>({...describe(q),status:"open",reason:q.unsupported ?? "Awaiting verification"}));
  report.inventory = hash(JSON.stringify(report.questions));
  unit.observer = observer;
}

export function validateSource({input,report},out) {
  report.tool = z3("",["--version"]);
  qualify(input,out);
  const {plan} = input.graph;
  report.correspondence = {guards:plan.guards,assignments:plan.assignments,replies:plan.localReplyValues,
    ...(plan.viewProjection && {views:plan.viewProjection})};
}

export function certify(unit,out) {
  const {input,report,observer} = unit;
  if (report.role==="calculation") {
    report.tool = z3("",["--version"]);
    const {model,qs} = loops(input.graph.plan);
    requireThat(same(qs.map(describe),report.questions.map(({status,reason,...d})=>d)),"Changed loop inventory");
    const {rows,proofs} = solve(model,qs,out);
    Object.assign(report,{questions:rows,proofs});
    return;
  }
  validateSource(unit,out);
  const initial = prove(input.graph,observer,out);
  const qs = inventory(initial.model,observer);
  requireThat(same(qs.map(describe),report.questions.map(({status,reason,...d})=>d)),"Changed question inventory");
  const first = solve(initial.model,qs,out);
  const next = strengthen(initial.model,observer,qs,first.rows,inventory,out);
  const model = next.model ?? initial.model;
  const proofs = {induction:initial.proof,...first.proofs};
  for (const [key,proof] of Object.entries(next.proofs ?? {})) proofs["stronger-"+key] = proof;
  Object.assign(report,{questions:next.rows ?? first.rows,delivery:model.delivery,stats:initial.stats,discovery:next.discovery,proofs,
    facts:[...model.states.values()].map(({tag,excluded,facts})=>({tag,excluded,facts:excluded ? [] : facts}))});
  Object.assign(unit,{model,qs:next.qs ?? qs});
}

export function complete(report) {
  if (report.role==="calculation") return !!report.compiled && report.compiled===report.program;
  const c = report.correspondence;
  return !!c && c.guards.checked === c.guards.branches && [c.assignments,c.replies].every(a=>
    a.open === 0 && a.unlisted === 0 && a.checked+a.inactive === a.fields);
}

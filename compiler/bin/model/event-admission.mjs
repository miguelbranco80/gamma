// A refusal is a single execution. Separately ask whether *any* typed
// request on this same source exit could pass all its executable checks.
// Never use a sampled input, successful commit or prefix as a premise.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {wordTable} from "./guard-words.mjs";
import {guardCoverage} from "./guard-evidence.mjs";
import {guardPlan,requestPlan} from "./guard-provenance.mjs";
import {cells,requestTerms} from "./guard-terms.mjs";
import {and} from "./induction-logic.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {solve} from "./source-prefix.mjs";

const query=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";

export function requestChecks(compiler,file,plan,{allRequests=false,local}={}) {
  const raw=allRequests ? requestPlan(compiler,file) : guardPlan(compiler,[file,file]);
  requireThat(raw.before===raw.after && hash(raw.before)===plan.digest,"Different request guard build");
  if (local) {
    const [call,extra]=raw.localRequests??[];
    requireThat(call?.operation===local && !extra && call.reply===null && !call.expiry && !call.readonly,
      "Missing or ambiguous local request projection");
    return [...raw.checks,{...call,local:true}];
  }
  return raw.checks;
}

// A reply guard also creates a request query. Filter those out against
// the generated protocol before scheduling any single-exit jobs.
export function singleCandidates(plan,checks) {
  const callers=plan.handlers.filter(h=>h.routes.length===1 && plan.callers.includes(h.event) &&
    h.routes[0].sends.length);
  if (!callers.length) return [];
  const remote=new Set(checks().filter(c=>c.reply===null).map(c=>c.operation));
  return callers.filter(h=>h.routes[0].sends.some(s=>remote.has(s.operation)));
}

// Optional numeric fields can have a fixed model value when absent.
// Drop only those normalizations on the hidden tail. Quantifying over
// arbitrary unused numbers makes a denial harder to rule out.
function queuedQuery(q) {
  const present=q.variables.find(v=>v.field==="queue.tail.#isSome" && v.type==="boolean");
  requireThat(present,"Missing assigned tail discriminator");
  const hidden=new Set(q.variables.filter(v=>/^queue\.tail\.#Some(?:\.|$)/.test(v.field) && v.type==="number")
    .map(v=>"(assert (=> (not "+present.id+") (= "+v.id+" 0)))"));
  return {...q,smt:q.smt.split("\n").filter(line=>!hidden.has(line)).join("\n")};
}

export function linkedRequest(checks,s,context,strings,index,assignment) {
  const check=checks.find(v=>v.operation===s.operation && v.reply===null);
  const q=check?.query;
  const joined=!!q?.joins?.length;
  requireThat(!(q?.queue && assignment && joined),"Unsupported assigned guard with text joins");
  const queued=q?.queue && q.queue===assignment?.operation && !joined;
  requireThat(q && (!q.queue || queued) && s.kind===(check.local?"local":check.readonly?"read":"write") &&
    (queued || joined || same(q.smt.split("\n").filter(x=>x.startsWith("(assert ")),["(assert true)"])),
    "Unsupported caller guard context");
  requireThat(q.variables.every((v,i)=>v.id==="x"+i) &&
    new Set(q.variables.map(v=>v.field)).size===q.variables.length,"Ambiguous caller guard fields");
  const inputs=queued?new Map([...context,...assignment.fields]):context;
  const part=requestTerms(queued?queuedQuery(q):q,s,inputs,strings,128,index,joined);
  requireThat(part.linked.length===q.variables.length,"Incomplete caller guard fields");
  return part;
}

// Only a directly dispatched caller with one unconditional send on this
// exit. No additional transition can be responsible for this refusal.
export function admissionQuery(p,plan,h,partition,index,checks) {
  const {claim,script,expected}=partition;
  requireThat(claim.boundary?.guarded && !claim.timer && !claim.boundary.emits &&
    !claim.boundary.deferred.length,"Deferred work, emissions or non-caller dispatch");
  const cell=claim.cells.find(c=>c.index===index), r=h.routes[index];
  const [s]=r.sends;
  requireThat(r.sends.length===1 && s.when==="true" && cell?.queue?.line===s.line &&
    cell.queue.operation===s.operation,"Expected one unconditional request on this exit");
  const {operation}=s;
  requireThat(h.from===claim.state && h.event===claim.event && h.line===claim.line &&
    p.info.digest===plan.digest,"Different request guard build");
  guardCoverage([p,p],checks);
  const strings=[...new Set([...plan.strings,...(plan.snapshots?.strings??[]),
    ...(checks.find(c=>c.operation===s.operation && c.reply===null)?.query?.strings??[])])];
  const part=linkedRequest(checks,s,cells("context",plan.context,h.vars),strings,0);

  // The partition already checks the condition against the exact source
  // index, even if another exit goes to the same state and operation.
  const base=and([h.domain,h.valid,r.when,s.when]);
  const text=script+"; "+h.from+" + "+h.event+" exit "+(index+1)+" · "+operation+" L"+s.line+"\n"+
    "; Separate guard variables for "+part.linked.join(", ")+"\n"+
    (part.joined ? wordTable(strings) : "")+part.header+
    "; Is the exit possible, is a typed request possible, can its guards pass?\n"+
    query(base)+query(and([base,part.typed]))+query(and([base,part.condition]));
  const answers=solve(text,{bytes:4<<20}).split("\n");
  requireThat(answers.length===expected.length+3 && same(answers.slice(0,-3),expected) &&
    answers.slice(-3).every(a=>a==="sat" || a==="unsat"),"Incomplete caller guard comparison");
  if (!same(answers.slice(-3),["sat","sat","unsat"])) return {reason:answers.at(-1)==="sat" ?
    "The projection permits a passing request. Reachability is unknown." : "No typed request established on this exit"};

  // Do not publish a contradiction from a hypothetical starting state.
  // Only a checked SQLite prefix and the matching refusal release it.
  return {confirm(refusal,out,number) {
    const {name,line,reply}=refusal.rule;
    requireThat(!reply && refusal.rule.operation===operation && claim.state===refusal.prior.tag &&
      claim.event===refusal.inputs.at(-1).event.kind &&
      p.layout.rules.some(v=>v.operation===operation && v.name===name && v.line===line && !v.reply && !v.from),
      "Missing caller or matching request guard");
    const proof={digest:hash(text),expected:answers};
    if (out) {
      proof.file="event-conflict-"+number+"-"+(index+1)+".smt2";
      writeFileSync(join(out,proof.file),text,{flag:"wx"});
    }
    return {operation,index,line:s.line,...h.routes.length>1 && {condition:cell.condition},linked:part.linked,proof};
  }};
}

export function branchConflict(compiler,file,p,plan,h,partition,index,refusal,out,number,checks) {
  const {claim}=partition;
  if (!claim.boundary?.guarded || claim.timer || claim.boundary.emits ||
      claim.boundary.deferred.length || refusal.rule.reply) return;
  const result=admissionQuery(p,plan,h,partition,index,checks?.()??requestChecks(compiler,file,plan));
  return result.confirm?.(refusal,out,number);
}

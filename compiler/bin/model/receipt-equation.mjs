// Compare the terminal state from one direct reply with that from
// losing its answer, issuing a read and handling the same payload there.
// We ask about successful decisions. The proof imposes no time equality,
// assumptions about what a service returns or sample-specific constants.
import { isolated } from "../core/solver.mjs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, or } from "./induction-logic.mjs";
import { inductionPlan } from "./induction.mjs";
import { hash, requireThat, same } from "./load.mjs";
import { complete, copy, input, link, saved, start } from "./order-formula.mjs";
import { rename, solve } from "./source-prefix.mjs";
import { textEquations } from "./text-equations.mjs";

export const receiptBounds = { routes:256,bytes:8<<20 };
const distinct = (x,y)=>"(distinct "+x+" "+y+")";

function slot(p,plan,from,event,index) {
  const [h,more] = plan.handlers.filter(h=>h.from===from && h.event===event);
  requireThat(h && !more && h.routes.length,"Missing or ambiguous handler for "+event);
  requireThat(h.ambient && !h.ambient.bind && !h.ambient.cancel &&
    !p.machine.keyedReplies?.has(event),"Unsupported delivery identity on "+event);
  return copy(h,index);
}

// The same post-state slots used for induction also describe a returned
// sum. Read each active payload against its runtime declaration. Exactly
// one tag must hold. Its absence or ambiguity is a failure of the proof.
function terminal(p,states,side) {
  const {machine,layout}=p;
  const invalid=[];
  side.routes=side.routes.flatMap(r=>{
    const state=states.get(r.to);
    const ty=layout.states[machine.version][r.to];
    const variants=typeof ty==="string" && layout.types[ty];
    if (variants?.[0]!=="variants") return [r];
    const tags=Object.keys(variants[1]).sort();
    const markers=fields=>Object.keys(fields).filter(k=>k.startsWith("saved.#is_")).sort();
    const keys=tags.map(tag=>"saved.#is_"+tag);
    requireThat(tags.length && same(keys,markers(state.slots)) && same(keys,markers(r.updates)) &&
      keys.every(k=>state.slots[k]==="Bool" && typeof r.updates[k]==="string"),"Incomplete terminal tags");
    const active=keys.map(k=>r.updates[k]);
    const total="(+ "+active.map(v=>"(ite "+v+" 1 0)").join(" ")+")";
    invalid.push(and([r.when,"(distinct "+total+" 1)"]));
    return tags.flatMap((tag,i)=>{
      if (active[i]==="false") return [];
      const prefix="saved.#as_"+tag;
      const payload=fields=>Object.fromEntries(Object.entries(fields)
        .filter(([k])=>k===prefix || k.startsWith(prefix+"."))
        .map(([k,v])=>["saved"+k.slice(prefix.length),v]));
      return [{...r,variant:{tag,shape:payload(state.slots)},updates:payload(r.updates),
        when:and([r.when,active[i]])}];
    });
  });
  requireThat(side.routes.length,"Incomplete terminal alternatives");
  return invalid;
}

function branch(p,states,r) {
  const state = states.get(r.to);
  requireThat(r.entered && !r.localReplies.length && complete(p,state,r,r.variant),
    "Not every reply enters a fully represented terminal state");
  const fields = Object.keys(r.variant ? r.variant.shape : state.shape);
  requireThat(fields.every(k=>r.updates[k]!==undefined),"Incomplete terminal value");
  return fields;
}

export function receiptEquation(p,plan,q) {
  requireThat(plan.digest===p.info.digest && !p.machine.local,
    "Need one decision plan for this build");
  const {from,checking,direct,loss,recovered} = q;
  const write = direct.split("::")[0], read = recovered.split("::")[0];
  const op = p.layout.operations[write], find = p.layout.operations[read];
  const type = op?.replies[direct.split("::")[1]];
  requireThat(op?.mode==="write" && find?.mode==="read" && type &&
    same(type,find.replies[recovered.split("::")[1]]) && ["TimedOut","UncertainCrash"].some(k=>loss===write+"::"+k),
    "Expected a write, loss and read with one shared reply type");
  const a = slot(p,plan,from,direct,0), b = slot(p,plan,from,loss,1), c = slot(p,plan,checking,recovered,2);
  // Only the named path. A different lookup or an intervening decision
  // needs another question. No state from a concrete run is assumed.
  // One send site in the source need not mean one send at runtime.
  // The positive check needs a possibly enabled read. For exclusion
  // consider ALL routes into the lookup state, including paths with
  // other or disabled sends. Missing links mean independent variables.
  const edges = b.routes.filter(r=>r.to===checking).map(r=>({
    transfer:and([r.when,link(c.vars,r.updates,saved)]),
    reads:r.sends.filter(s=>s.kind==="read" && s.operation===read).map(s=>rename(s.when,b.index)),
  }));
  requireThat(edges.some(e=>e.reads.length),"No lookup on this path");
  const states = new Map(plan.states.map(s=>[s.tag,s]));
  const invalid = [...terminal(p,states,a),...terminal(p,states,c)];
  requireThat(a.routes.length*c.routes.length*edges.length<=receiptBounds.routes,"Too many receipt branches");
  const fields = new Map([...a.routes,...c.routes].map(r=>[r,branch(p,states,r)]));
  const common = and([a.domain,b.domain,c.domain,link(a.vars,b.vars,k=>start(k)||saved(k)),
    link(a.vars,c.vars,k=>start(k)||input(k)),or(edges.map(e=>e.transfer))]);
  const comparisons = [];
  for (const left of a.routes) for (const right of c.routes) {
    const other = left.to!==right.to || left.variant?.tag!==right.variant?.tag;
    requireThat(other || same(fields.get(left),fields.get(right)),"Inconsistent terminal fields");
    const changed = other ? "true" : or(fields.get(left).map(k=>
      distinct(left.updates[k],right.updates[k])));
    comparisons.push(and([left.when,right.when,changed]));
  }
  const header = [0,1,2].map(i=>rename(plan.smt,i)).join("\n")+textEquations(plan,3,receiptBounds.bytes);
  const issued = or(edges.map(e=>and([e.transfer,or(e.reads)])));
  const possible = and([common,issued,...[a,c].map(d=>or(d.routes.map(r=>r.when)))]);
  return { header,a,b,c,common,possible,different:and([common,or([...invalid,...comparisons])]) };
}

export function question(sample,loss) {
  const [one] = sample.direct.history.inputs;
  const [two,three] = sample.recovered.history.inputs;
  return { from:sample.start.state.tag, direct:one.event.kind, loss:loss ?? two.event.kind,
    checking:sample.recovered.history.steps[0].state, recovered:three.event.kind };
}

export function checkEquation(p,plan,q,out,index=0) {
  const formula = receiptEquation(p,plan,q);
  const script = "; Build "+plan.digest+"\n; "+JSON.stringify(q)+"\n"+formula.header+
    "\n; At least one possible pair of routes.\n" + isolated(formula.possible)+
    "; Could they finish with different tags or values?\n(assert "+formula.different+")\n(check-sat)\n";
  const result = solve(script,receiptBounds);
  if (result!=="sat\nunsat") return { status:"open",reason:result==="sat\nsat" ?
    "Possible terminal difference in the decision model" : "Could not establish a nonempty comparison" };
  const proof = { digest:hash(script),build:plan.digest,expected:["sat","unsat"] };
  if (out) {
    proof.file = "receipt-"+(q.loss.endsWith("::UncertainCrash") ? "reopened-" : "")+index+".smt2";
    writeFileSync(join(out,proof.file),script,{flag:"wx"});
  }
  return { status:"proved",proof };
}

function agrees(sample) {
  return sample.sameTerminal && !sample.difference && sample.direct.ending.tag===sample.recovered.ending.tag;
}

// One jointly successful pair in SQLite is mandatory. Satisfiability of
// a widened projection cannot establish reachability or rule out faults.
export function agreement(p,plan,samples,out) {
  const rows = [];
  for (const [index,s] of samples.entries()) {
    const q = question(s);
    const row = { sample:index,...q };
    try {
      Object.assign(row,checkEquation(p,plan,q,out,index));
      if (row.status==="proved" && (!agrees(s) || (s.control && !agrees(s.control)))) {
        row.status = "disagreement";
        row.reason = "Committed states or answers disagree with the terminal equality.";
      }
    } catch (e) { Object.assign(row,{ status:"unsupported",reason:e.message.slice(0,240) }); }
    rows.push(row);
  }
  return { rows,
    scope:"Same starting state, immutable arguments and reply payload. Direct reply versus the named loss, lookup and recovered reply. If both routes commit, compare the full terminal tag and stored value, at independent clocks.",
    limits:"No intervening decisions. A named path can be absent for some inputs. No guarantee of completion, equal effects, correct lookup key or actual service behavior." };
}

export function receiptAgreement(compiler,file,p,samples,out) {
  try {
    const plan = inductionPlan(compiler,file,p.info.digest);
    return agreement(p,plan,samples,out);
  } catch (e) { return { rows:[],error:e.message.slice(0,240) }; }
}

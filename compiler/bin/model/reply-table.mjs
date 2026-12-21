// A decision table answers a conditional question. If this matching
// reply commits and the view can be read, what will that field say?
// Compute candidate intervals first. Throw the optimizer results away
// as assumptions and prove the complete table from the checked branches.
import { and, holds, numeric, or } from "./induction-logic.mjs";
import { checkTextSites,copiedReply,replyValues,savedTerm } from "./reply-text-value.mjs";
import { dependencies } from "./numeric-thresholds.mjs";
import { requireThat, same } from "./load.mjs";
import { replyBoundary,replayClosure } from "./reply-fifo.mjs";
import { isolated as query } from "../core/solver.mjs";
import { outstanding } from "./reply-outstanding.mjs";
import { solve } from "./source-prefix.mjs";
import { remoteCaller } from "./reply-table-local.mjs";
import { conditionalParts, conditionTerm } from "./reply-conditions.mjs";

const limits={bytes:4<<20,events:12,branches:12,cells:32,ms:3500};
const push=x=>"(push 1)\n(assert "+x+")\n";
const pop="(pop 1)\n";

const no=x=>"(not "+x+")";
const once=xs=>xs.length===1 ? xs[0] : "(= 1 (+ "+xs.map(x=>"(ite "+x+" 1 0)").join(" ")+"))";
const admitted=h=>and([h.domain,h.valid]);
const tests=(h,terms)=>terms.map(x=>query(and([admitted(h),x]))).join("");
const input=k=>(k==="input" || k.startsWith("input.")) && !k.includes("#");

function output(plan,m,h,field,state) {
  const matches=r=>r.state===state && r.view===field.view && same(r.to,field.to);
  const rows=plan.viewConstants.filter(matches);
  const terminal=plan.states.find(s=>s.tag===state)?.terminal;
  const decorated=plan.viewText.filter(matches), copies=plan.viewCopies.filter(matches);
  requireThat(terminal===m.terminalTags.has(state) && rows.length+decorated.length+copies.length===1,
    "Missing or conditional literal or reply field in "+state);
  if (!rows.length) {
    const read=decorated[0] ?? copies[0];
    requireThat(terminal && read.variant==null,"Conditional or non-final reply text in "+state);
    return replyValues(plan,h,read).map(v=>({state,terminal,line:read.line,...v}));
  }
  const [{value,line}]=rows;
  requireThat(["string","boolean"].includes(typeof value) || Number.isSafeInteger(value),"Invalid answer in "+state);
  return [{state,terminal,value,line}];
}

// Every admissible route has a finite integer minimum and maximum.
// Endpoints suggest breakpoints even when one route has a hole (e.g.
// a test for equality). A missed interior change fails the final query.
function intervals(h,field,run) {
  const x=h.vars[field];
  let script="";
  for (const r of h.routes) for (const direction of ["minimize","maximize"]) {
    script+='(echo "bound")\n'+push(and([admitted(h),r.when]))+
      "("+direction+" "+x+")\n(check-sat)\n(get-objectives)\n"+pop;
  }
  const answers=run(script).split("bound\n").slice(1);
  requireThat(answers.length===2*h.routes.length,"Incomplete reply ranges");
  const cuts=new Set();
  for (const [i,s] of answers.entries()) {
    if (/^unsat\b/.test(s)) continue;
    const raw=s.trim().match(/^sat\s+\(objectives\s+\(x\d+ (\d+|\(- \d+\))\s*\)\s*\)$/)?.[1];
    const n=Number(raw?.replace(/^\(- (\d+)\)$/,"-$1"));
    requireThat(Number.isSafeInteger(n),"No finite reply boundary");
    // MAX_SAFE_INTEGER + 1 is exact. It is a sentinel, never a payload.
    cuts.add(n+i%2);
  }
  const sorted=[...cuts].sort((a,b)=>a-b);
  return sorted.slice(1).map((stop,i)=>({field,lo:sorted[i],hi:stop-1}));
}

export function membership(h,c,strings) {
  if (c.condition) return conditionTerm(h,c.condition,strings);
  if (!c.field) return "true";
  if (typeof c.flag==="boolean") return c.flag ? h.vars[c.field] : no(h.vars[c.field]);
  return and([holds(h.vars,{a:c.field,op:">=",b:c.lo}),holds(h.vars,{a:c.field,op:"<=",b:c.hi})]);
}

function propose(plan,h,run,known) {
  if (new Set(h.routes.map(r=>r.to)).size===1) return [{to:h.routes[0].to}];
  const used=dependencies(plan.smt)(h,h.routes.map(r=>r.when)).filter(([k])=>k!==known);
  const fields=used.filter(([k])=>input(k));
  function check(queries) {
    const results=run(tests(h,queries)).split("\n");
    requireThat(results.length===queries.length && results.every(x=>x==="sat" || x==="unsat"),
      "Incomplete reply split");
    return results.map(x=>x==="sat");
  }
  function relations() {
    requireThat(!check([no(once(h.routes.map(r=>r.when)))])[0],"Incomplete proof of public replies");
    return conditionalParts(plan,h,used,check);
  }
  if (fields.length!==1) return relations();
  const [[field,type]]=fields;
  if (!numeric(type) && type!=="Bool") return relations();
  const parts=type==="Bool" ? [false,true].map(flag=>({field,flag})) : intervals(h,field,run);
  requireThat(parts.length && parts.length<=limits.cells,"Missing or oversized reply ranges");
  const checks=parts.flatMap(c=>h.routes.map(r=>and([r.when,membership(h,c)])));
  const results=check(checks);
  const cells=[];
  for (const [i,c] of parts.entries()) {
    const possible=new Set(h.routes.filter((_,j)=>results[i*h.routes.length+j]).map(r=>r.to));
    if (!possible.size) continue;
    if (possible.size!==1) return relations();
    const [to]=possible, prior=cells.at(-1);
    if (prior?.to===to && prior.hi!==undefined && prior.hi+1===c.lo) prior.hi=c.hi;
    else cells.push({...c,to});
  }
  return cells;
}

// A single waiting label can be paired with one or more literal values
// returned through the terminal payload. Only propose a complete set of
// readable outputs. The ordinary table check still proves every cell.
function returnedLabels(plan,p,{field,hs}) {
  try {
    const entries=hs.map(h=>({event:h.event,cells:[...new Set(h.routes.map(r=>r.to))]
      .flatMap(to=>output(plan,p.machine,h,field,to))}));
    const cells=entries.flatMap(e=>e.cells);
    return cells.some(c=>c.returned) && new Set(cells.map(c=>c.value)).size>1 &&
      checkTextSites(plan,hs,entries,field,p.layout);
  } catch { return false; }
}

export function* tableJobs(plan,p) {
  const extra=[],returns=[];
  const groups=Map.groupBy(plan.handlers.filter(h=>p.machine.inputs.replies.has(h.event)),
    h=>JSON.stringify([h.from,h.event.split("::")[0]]));
  for (const hs of groups.values()) {
    const {from:state,event}=hs[0], operation=event.split("::")[0];
    const destinations=new Set(hs.flatMap(h=>h.routes.map(r=>r.to)));
    if (destinations.size<2) continue;
    const literals=plan.viewConstants.filter(r=>destinations.has(r.state));
    for (const rs of Map.groupBy(literals,r=>JSON.stringify([r.view,r.to])).values()) {
      const {view,to}=rs[0];
      const job={state,operation,field:{view,to},hs};
      if (new Set(rs.map(r=>r.value)).size>=2) yield job;
      else {
        const match=r=>destinations.has(r.state) && r.view===view && same(r.to,to);
        if (plan.viewText.some(match) || plan.viewCopies.some(r=>match(r) && copiedReply(plan,hs,r)))
          extra.push(job);
        else if (plan.viewCopies.some(match)) returns.push(job);
      }
    }
  }
  // A new one-literal candidate must not consume an existing row's budget.
  yield* extra;
  for (const job of returns) if (returnedLabels(plan,p,job)) yield job;
}

function domain(plan,p,{state,operation,field,hs}) {
  const m=p.machine, from=m.source.states[state], op=p.layout.operations[operation];
  requireThat(!plan.gaps.length && remoteCaller(p,operation,hs) && !m.keyedReplies?.size &&
    (!m.local || Object.values(m.source.states).every(s=>!s.defer.length)) && typeof p.views[field.view]==="function",
    "Incomplete decisions, unsupported local peer, keyed reply or missing view");
  requireThat(from && op && ["read","write"].includes(op.mode),"Unsupported reply operation");
  const events=Object.keys(op.replies).map(tag=>operation+"::"+tag).sort();
  requireThat(events.length && events.length<=limits.events &&
    same(events,[...m.inputs.replies].filter(k=>k.startsWith(operation+"::")).sort()) &&
    same(events,hs.map(h=>h.event).sort()) && hs.every(h=>h.from===state && from.on[h.event]===h.line &&
      h.domain && h.valid && h.routes.length && h.routes.length<=limits.branches && h.routes.every(r=>r.when)),
    "Missing, repeated or oversized reply handler");
}

export function certifyTable(plan,p,job) {
  domain(plan,p,job);
  const fifo=replyBoundary(plan,p,job.state,job.hs);
  return prove(plan,p,job,fifo);
}

// This is a different theorem. Keep the direct table open where FIFO
// replay could change the final state, even if its answer is unchanged.
export function certifyShared(plan,p,job) {
  domain(plan,p,job);
  const closure=replayClosure(plan,p,job.state,job.hs);
  return prove(plan,p,job,undefined,closure);
}

function prove(plan,p,job,fifo,closure) {
  const m=p.machine, {state,operation,field}=job;
  const deadline=performance.now()+limits.ms;
  function run(body) {
    const left=Math.floor(deadline-performance.now());
    requireThat(left>0,"Reply table time limit");
    return solve(plan.smt+body,limits,left);
  }
  const live=closure ? outstanding(plan,job,run) : {hs:job.hs};
  const {hs}=live;
  const entries=[], expected=[], conflicts=[];
  let proof="; "+state+" "+operation+" "+[field.view,...field.to].join(".")+"\n";
  if (closure) {
    proof+="; Fresh only. Immediate exits before any deferred inputs. Check all visible answers in "+
      JSON.stringify(closure)+"\n";
    if (live.field) {proof+=live.proof; expected.push("sat","unsat");}
  }
  if (fifo) proof+="; No deferred handler can run after a matching reply. "+JSON.stringify(fifo)+"\n";
  for (const h of hs) {
    const parts=propose(plan,h,run,live.field);
    const cells=parts.flatMap(({to,...part})=>output(plan,m,h,field,to).map(value=>({...part,...value})));
    requireThat(cells.length && expected.length+cells.length<=limits.cells,"Missing or oversized table");
    if (closure) for (const cell of cells) {
      const states=closure.closure.find(c=>c.from===cell.state)?.states;
      requireThat(states?.length && !cell.text && !cell.returned &&
        states.every(tag=>{
          const values=output(plan,m,h,field,tag);
          return values.length===1 && !values[0].text && !values[0].returned &&
            values[0].value===cell.value;
        }),"Deferred replay can change the public answer after "+cell.state);
      cell.possibleStates=states;
    }
    entries.push({event:h.event,line:h.line,cells});
    const terms=cells.map(c=>membership(h,c,plan.strings));
    proof+="; "+h.event+" at L"+h.line+" · "+Object.entries(h.vars).map(([k,v])=>k+"="+v).join(", ")+"\n";
    for (const [i,c] of cells.entries()) {
      const via=c.text ?? (c.returned && {stored:c.returned,literal:c.value});
      proof+="; "+c.state+" at L"+c.line+(via ? " via "+JSON.stringify(via) : "")+"\n"+tests(h,[terms[i]]);
      expected.push("sat");
    }
    // Include all exits from the decision inventory, even the ones that
    // had no satisfiable proposal. Each validated input has one case and
    // one destination. Eligibility for delivery is a separate question.
    const wrong=h.routes.map(r=>{
      const matching=cells.flatMap((c,i)=>{
        if (c.state!==r.to) return [];
        return [c.text || c.returned ? and([terms[i],savedTerm(plan,h,r,c)]) : terms[i]];
      });
      return and([r.when,no(or(matching))]);
    });
    conflicts.push(and([admitted(h),or([no(once(terms)),no(once(h.routes.map(r=>r.when))),...wrong])]));
  }
  if (checkTextSites(plan,hs,entries,field,p.layout)) {
    proof+="; Also check projected evaluations on the handlers for terminal text.\n";
    for (const h of hs) for (const site of h.sites)
      conflicts.push(and([admitted(h),site.when,no(site.safe)]));
  }
  proof+="; Any uncovered input, overlapping cases or disagreeing exit?\n"+query(or(conflicts));
  expected.push("unsat");
  requireThat(run(proof)===expected.join("\n"),"Incomplete proof of public replies");
  const claim={state,operation,field,entries,...(m.local && {callerCommit:true}),...(fifo && {fifo})};
  if (closure) return {claim:{...claim,closure,...(live.field && {liveFlag:live.field})},
    hs,script:plan.smt+proof,expected};
  return {claim,script:plan.smt+proof,expected};
}

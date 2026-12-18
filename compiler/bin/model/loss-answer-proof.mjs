// Once a write timeout or uncertain crash was settled, can this public
// answer still be read at completion? Mark the event, never a field of
// the application. A later successful payment does not erase that event.
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {enforcedProgram} from "./compare-rules.mjs";
import {checkEffects,CoverageError} from "./decision-coverage.mjs";
import {inductRelations,inductionPlan,relationCandidates,relationCertificate} from "./induction.mjs";
import {and,invariant,numeric,or,tagSlot} from "./induction-logic.mjs";
import {hash,requireThat,same,wireKey} from "./load.mjs";
import {checkedAnswers} from "./read-answers.mjs";
import {freshReplyStates} from "./reply-fifo.mjs";
import {replyInventory} from "./reply-inventory.mjs";
import {solve} from "./source-prefix.mjs";
import {lossDetails,confirmedDetails} from "./loss-details.mjs";

const limit={operations:8,states:48,steps:512,facts:1800,questions:128,bytes:4<<20};
const stamp=({evidence,...data})=>hash(JSON.stringify(data));
const literal=x=>typeof x==="string" || typeof x==="boolean" || Number.isSafeInteger(x);
const loss=tag=>tag==="TimedOut" || tag==="UncertainCrash";
const query=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";
const artifact="loss-answers.smt2";

// A separately checked whole read can rule out an alias even if an arm
// constructs text. For example "Check " + ticket cannot be "Unavailable".
// Keep arbitrary copies unconstrained. No inverse of concatenation.
function mayDisplay(expr,path,value) {
  if (!expr) return true;
  if (expr.cases?.length) return expr.cases.some(c=>mayDisplay(c.value,path,value));
  if (path.length) return mayDisplay(expr.record?.find(f=>f.name===path[0])?.value,path.slice(1),value);
  if (Object.hasOwn(expr,"literal")) return expr.literal===value;
  if (expr.join && typeof value==="string") {
    const edge=(x,i)=>x.join?edge(x.join.at(i),i):x.literal;
    const first=edge(expr,0),last=edge(expr,-1);
    if (typeof first==="string" && !value.startsWith(first)) return false;
    if (typeof last==="string" && !value.endsWith(last)) return false;
  }
  return true;
}

// For a public variant copied from storage, ask about tags which occur
// on some terminal assignment. A non-copy or an unprojected assignment
// remains possible for every tag. Never infer anything about the payload.
function variantTags(plan,p,{view,to,type},terminal) {
  const names=Object.keys(p.layout.types[type][1]);
  const copies=new Map(),rows=[];
  for (const c of plan.viewCopies) {
    if (c.view!==view || c.variant!==null || !same(c.to,to) || !terminal.includes(c.state)) continue;
    const prefix=["saved",...c.from].join(".")+".#is_";
    const {slots}=plan.states.find(s=>s.tag===c.state);
    if (!names.every(k=>slots[prefix+k]==="Bool")) continue;
    requireThat(!copies.has(c.state),"Ambiguous variant read");
    copies.set(c.state,prefix);
  }
  const path=[...to.map(wireKey),"tag"];
  for (const value of names) {
    const flags=new Map([...copies].map(([state,prefix])=>[state,prefix+value]));
    if (!plan.handlers.some(h=>h.routes.some(r=>flags.has(r.to) && r.updates[flags.get(r.to)]==="true"))) continue;
    rows.push({selector:{view,path,literal:value},possible:terminal,flags});
  }
  return rows;
}

// A literal is unconditional for one state and one field. A different
// terminal can show the same literal. An unprojected arm could show
// *any* value. Keep it in every question on the field. Never substitute
// a private tag for a missing public expression.
function selectors(plan,p,fields,reads) {
  const terminal=[...p.machine.terminalTags];
  if (!Object.keys(p.views).length) return terminal.map(state=>({selector:{state},possible:[state]}));
  const rows=[];
  for (const field of fields) {
    const {view,to,unsupported}=field;
    if (unsupported==="named variant") rows.push(...variantTags(plan,p,field,terminal));
    if (unsupported) continue;
    const path=to.map(wireKey), arms=reads.find(r=>r.view===view)?.arms;
    const values=new Map(), copies=new Map();
    for (const c of plan.viewConstants) {
      if (c.view!==view || !same(c.to,to) || !p.machine.terminalTags.has(c.state)) continue;
      requireThat(!values.has(c.state) && literal(c.value),"Ambiguous terminal literal");
      values.set(c.state,c.value);
    }
    // A task can return every label via one terminal tag. Use the
    // compiler's checked assignments for a lexical copy. Direct literals
    // suggest questions only. Every assignment, including a conditional
    // in a helper or one missing from the projection, must be tested.
    const literals=new Set(values.values());
    for (const c of plan.viewCopies) {
      if (c.view!==view || c.variant!==null || !same(c.to,to) || !p.machine.terminalTags.has(c.state)) continue;
      const key=["saved",...c.from].join(".");
      if (plan.states.find(s=>s.tag===c.state).shape[key]!=="String") continue;
      requireThat(!values.has(c.state) && !copies.has(c.state),"Ambiguous terminal copy");
      copies.set(c.state,key);
      for (const h of plan.handlers) for (const r of h.routes) if (r.to===c.state) {
        const term=r.updates[key];
        if (/^\d+$/.test(term) && typeof plan.strings[term]==="string") literals.add(plan.strings[term]);
      }
    }
    for (const value of literals) {
      const possible=terminal.filter(tag=>values.has(tag)?values.get(tag)===value:
        mayDisplay(arms?.find(a=>a.state===tag)?.evidence.formula,path,value));
      rows.push({selector:{view,path,literal:value},possible,copies,values});
    }
  }
  return rows;
}

// Count Pending and Dispatched attempts together. Matching replies take
// one. A stay may cancel more. Retaining those siblings overestimates
// what is live. Entry drops all the old attempts, even on re-entry.
// Lease changes never issue a new attempt. Ordinary ignores can be
// skipped because they only decrease the actual count.
function requests(moves,operations) {
  // Skip this extra bookkeeping on ordinary unconditional send/receive
  // paths. Omitting a counter only allows more replies in the model.
  const tracked=new Set();
  for (const [op,{silent}] of operations) if (silent.size) tracked.add(op);
  const incoming=Map.groupBy(moves,m=>m.r.to);
  for (const {h} of moves) if (h.event?.includes("::")) {
    const op=h.event.split("::")[0];
    if ((incoming.get(h.from)??[]).some(({r})=>!r.entered ||
        !r.sends.some(s=>s.operation===op && s.when==="true"))) tracked.add(op);
  }
  const methods=Array.from(tracked,(op,i)=>({op,key:"live("+op+")",variable:"live"+i}));
  const declarations=methods.map(({variable,key})=>"; "+key+"\n(declare-const "+variable+" Int)\n").join("");
  function* candidates({tag,shape}) {
    for (const {op,key:a} of methods) {
      const counts=(incoming.get(tag)??[]).map(({r})=>r.sends.filter(s=>s.operation===op).length);
      const batch=Math.max(0,...counts);
      yield {a,op:"<=",b:0};
      if (batch) yield {a,op:"<=",b:1};
      if (batch>1) {
        // If the machine saves how many arrived, their sum with the
        // live count can still be bounded after multiple partial stays.
        for (const b of [batch,batch-1]) {
          if (b>1) yield {a,op:"<=",b};
          for (const [plus,type] of Object.entries(shape)) if (numeric(type)) yield {a,plus,op:"<=",b};
        }
      }
    }
  }
  function update(h,r,ignored) {
    const pre={...h.vars},post={...r.updates},guards=[h.domain,r.when];
    for (const {op,key,variable} of methods) {
      const old=h.from===null?"0":variable;
      // An ignored loss before this decision and the reply handled by
      // this decision must have retired different matching attempts.
      const take=Number(ignored===op)+Number(!!h.event?.startsWith(op+"::"));
      if (h.from!==null) guards.push("(>= "+old+" "+take+")");
      const kept=r.entered?"0":take?"(- "+old+" "+take+")":old;
      const issued=r.sends.filter(s=>s.operation===op).map(s=>"(ite "+s.when+" 1 0)");
      pre[key]=old;
      post[key]=issued.length?"(+ "+kept+" "+issued.join(" ")+")":kept;
    }
    return {pre,post,guard:and(guards)};
  }
  return {declarations,candidates,update};
}

// The unmarked copy overapproximates *all* prefixes. On each handled
// loss also start a marked copy at the very destination of that exit.
// Every subsequent decision in the copy stays marked, including other
// losses and re-entry into the same state. The copies share no premises.
function history(plan,operations) {
  const states=new Map(),steps=[],endings=new Map();
  const names=new Map(plan.states.map(s=>[s.tag,s]));
  const numbers=[...new Set([0,1,2,...plan.constants.filter(n=>n>=0 && n<=32).slice(0,8)])];
  let guesses=0;
  const moves=plan.handlers.flatMap(h=>h.routes.map(r=>({h,r})));
  const pending=requests(moves,operations), extra=[];
  function state(op,tag) {
    const key=op?op+"/"+tag:tag;
    if (!states.has(key)) {
      const s=names.get(tag);
      const facts=s.terminal ? [] : relationCandidates({},s.shape,[],numbers).filter(f=>typeof f.b!=="string");
      requireThat((guesses+=facts.length)<=limit.facts,"Too many saved-value candidates");
      if (!s.terminal) extra.push([s,facts]);
      states.set(key,{tag:key,excluded:true,facts});
    }
    return key;
  }
  function add({h,r},before,after,ignored) {
    requireThat(steps.length<limit.steps && h.domain && r.when,"Missing or excessive decision paths");
    if (h.from!==null) requireThat(Object.keys(names.get(h.from).shape).every(k=>typeof h.vars[k]==="string"),
      "Incomplete saved values before a decision");
    const from=h.from===null?null:state(before,h.from), to=state(after,r.to);
    const {pre,post,guard}=pending.update(h,r,ignored);
    const event=ignored?"(ignored "+ignored+" loss) then "+h.event:h.event;
    const item={h:{from,event,vars:pre},r:{to,line:r.line},pre,post,guard,id:"lossDecision"+steps.length};
    steps.push(item);
    if (after && names.get(r.to).terminal) {
      requireThat(r.entered,"Unexpected terminal stay");
      endings.get(after).push({item,tag:r.to,event:h.event});
    }
  }
  for (const m of moves) add(m,null,null);
  const outgoing=Map.groupBy(moves,m=>m.h.from);
  for (const [operation,{losses,silent}] of operations) {
    endings.set(operation,[]);
    const reached=new Set();
    // An ignored reply consumes the live claim but preserves state and
    // saved fields. The next explicit decision can be ANY exit from
    // that state. Fold this settlement into the next explicit move.
    // If that move is itself a loss, marking that second loss suffices.
    for (const m of moves) if (losses.includes(m.h.event) || silent.has(m.h.from)) {
      add(m,null,operation,losses.includes(m.h.event)?null:operation);
      reached.add(m.r.to);
    }
    // Closure under *all* handlers, including timers and buffered callers.
    for (const tag of reached) for (const m of outgoing.get(tag)??[]) {
      add(m,operation,operation);
      reached.add(m.r.to);
    }
  }
  // Extra guesses never displace the original saved-state vocabulary.
  for (const [s,facts] of extra) for (const fact of pending.candidates(s)) {
    if (guesses>=limit.facts) break;
    facts.push(fact);
    guesses++;
  }
  for (const [s,facts] of extra) {
    // Only outer tags are unconditional. A nested tag may be absent.
    for (const [a,type] of Object.entries(s.slots??{})) if (type==="Bool" && tagSlot(a) &&
        a.indexOf("#")===a.lastIndexOf("#") && guesses+2<=limit.facts &&
        plan.handlers.every(h=>h.from!==s.tag || typeof h.vars[a]==="string")) {
      facts.push({a,op:"==",b:true},{a,op:"==",b:false});
      guesses+=2;
    }
  }
  return {header:plan.smt+pending.declarations,steps,states,endings,operations:[],rules:[]};
}

function prove(plan,operations,answers,out) {
  const model=history(plan,operations);
  const {proof,stats}=inductRelations(model);
  const {header,states,endings}=model, base=relationCertificate(model);
  requireThat(base.startsWith(header) && proof.digest===hash(base),"Different loss induction");
  let script="; Build "+plan.digest+"\n"+header+"(push 1)\n"+base.slice(header.length)+"(pop 1)\n";
  const rows=[];
  for (const [operation,{losses,silent}] of operations) {
    if (silent.size) script+="; Include ignored settlements in "+[...silent].join(", ")+"\n";
    const entries=endings.get(operation);
    for (const {item:s} of entries) {
      const enabled=and([invariant(states.get(s.h.from),s.pre),s.guard]);
      script+="; "+s.h.from+" on "+s.h.event+" -> "+s.r.to+" L"+s.r.line+"\n"+
        "(define-fun "+s.id+" () Bool "+enabled+")\n";
    }
    for (const {selector,possible,copies,flags} of answers) {
      const index=plan.strings.indexOf(selector.literal);
      const candidates=entries.filter(e=>possible.includes(e.tag)).map(({item,tag})=>{
        if (flags?.has(tag)) {
          const flag=item.post[flags.get(tag)];
          return flag?and([item.id,flag]):item.id;
        }
        const key=copies?.get(tag);
        const term=key && item.post[key];
        return index>=0 && term ? and([item.id,"(= "+term+" "+index+")"]) : item.id;
      });
      script+="; Possible terminal arms: "+possible.join(", ")+"\n"+
        "; After settling "+losses.join(" or ")+", can a terminal read show "+
        JSON.stringify(selector)+"?\n"+query(or(candidates));
      rows.push({operation,losses,selector});
    }
  }
  const expected=solve(script,limit).split("\n");
  requireThat(expected.length===rows.length+2 && same(expected.slice(0,2),["sat","unsat"]) &&
    expected.every(x=>x==="sat" || x==="unsat"),"Unconfirmed loss certificate");
  rows.forEach((r,i)=>r.excluded=expected[i+2]==="unsat");
  const evidence={solver:proof.solver,digest:hash(script),expected};
  if (out) {
    writeFileSync(join(out,artifact),script,{flag:"wx"});
    evidence.file=artifact;
  }
  const result={rows,stats,proof:evidence};
  const details=lossDetails(plan,answers,endings,result,script,limit,out);
  if (details) result.details=details;
  return result;
}

export async function lossAnswerProof(compiler,file,e,out) {
  const digest=e.currentInduction?.digest??e.currentExecutions?.program?.digest;
  if (!digest || e.currentInduction?.requests?.every(r=>r.kind!=="write")) return;
  const report={digest,limit,gaps:[],
    scope:"Fresh successful decisions. At or after settling one of the listed write replies, including an ignored reply, exclude the selected literal from successful terminal reads, or the named terminal tag when there is no view.",
    limits:"Trust the checked compiler projections, Z3 and managed dispatch. No upgrades or peer queues. Open rows and abstract solver models establish no reachability, delivery, authorization or recipient effect."};
  try {
    const plan=inductionPlan(compiler,file,digest);
    if (!plan.replySchema.operations.some(o=>o.mode==="write") || !plan.states.some(s=>s.terminal)) return;
    requireThat(!plan.gaps.length && plan.states.length<=limit.states && plan.smt.length<=limit.bytes,
      "Incomplete or oversized loss projection");
    const p=await enforcedProgram(compiler,file);
    requireThat(!p.machine.local && !p.machine.keyedReplies?.size,"Local or keyed replies need separate evidence");
    checkEffects(plan);
    freshReplyStates(plan,p);
    const {fields,inputs}=replyInventory(plan,p);
    const operations=new Map();
    const ignored=[];
    for (const i of inputs) if (i.mode==="write" && loss(i.tag) &&
      plan.replySchema.pending.some(([s,k])=>s===i.state && k===i.operation)) {
      if (!operations.has(i.operation)) operations.set(i.operation,{losses:[],silent:new Set()});
      const {losses,silent}=operations.get(i.operation);
      if (!losses.includes(i.event)) losses.push(i.event);
      if (i.handling!=="on") {
        silent.add(i.state);
        ignored.push({state:i.state,event:i.event,handling:i.handling});
      }
    }
    if (ignored.length) report.ignored=ignored;
    if (!operations.size) return;
    const reads=checkedAnswers(e.readSafety,digest);
    if (reads.length) report.reads=e.readSafety.evidence;
    const answers=selectors(plan,p,fields,reads);
    requireThat(answers.length && operations.size<=limit.operations &&
      operations.size*answers.length<=limit.questions,"No terminal literals or too many loss questions");
    Object.assign(report,prove(plan,operations,answers,out),{status:"analyzed"});
    report.evidence=stamp(report);
  } catch (err) {
    report.status=err instanceof CoverageError?"disagreement":"unverified";
    report.error=err.message.slice(0,200);
    report.gaps.push(report.error);
  }
  return report;
}

export function checkedLossAnswers(report,digest,out) {
  try {
    if (!digest || report?.digest!==digest || report.status!=="analyzed" || report.evidence!==stamp(report)) return [];
    const {rows,proof}=report, {expected}=proof;
    if (!rows.length || rows.length>limit.questions || !/^[0-9a-f]{64}$/.test(proof.digest) ||
        expected.length!==rows.length+2 || !same(expected.slice(0,2),["sat","unsat"]) ||
        out && (proof.file!==artifact || hash(readFileSync(join(out,artifact)))!==proof.digest)) return [];
    for (const [i,{operation,losses,selector:s,excluded}] of rows.entries()) {
      if (!operation || !losses.length || !losses.every(k=>["TimedOut","UncertainCrash"].some(t=>k===operation+"::"+t)) ||
          !(s.state || s.view && Array.isArray(s.path) && literal(s.literal)) ||
          typeof excluded!=="boolean" || expected[i+2]!== (excluded?"unsat":"sat")) return [];
    }
    return rows;
  } catch {return [];}
}

export function checkedLossDetails(report,digest,out) {
  return confirmedDetails(report,checkedLossAnswers(report,digest,out),out);
}

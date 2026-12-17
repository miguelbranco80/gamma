// Include every caller exit, even when a guard may be impossible.
// With no possible entry, a receiver can leave some kinds buffered.
// Otherwise it handles each kind until a first change of state, then
// can only ignore or defer the remaining inputs. A timed self-entry
// consumes the current input with no skipped prefix to revisit.
import {and,or} from "./induction-logic.mjs";
import {requireThat,same} from "./load.mjs";
import {remoteBoundary} from "./remote-fifo.mjs";
import {query} from "./reply-result.mjs";

export const issued=c=>c.requests??(c.queue?[c.queue]:[]);
export const exits=g=>g.routes.filter(r=>r.entered && !r.renewal);
export const canStay=g=>!!g.passive?.length || g.routes.some(r=>!r.entered || r.renewal);

export function commitGraph(plan,p,h,claim,{renewals=false}={}) {
  const m=p.machine, states=m.source.states, {possible}=claim.fifo;
  requireThat(!plan.gaps.length && !m.local && !m.keyedReplies?.size && !h.ambient.cancel &&
    same(remoteBoundary(plan,p,h),claim.fifo),"Incomplete replay inventory");
  return claim.cells.map(c=>{
    if (!c.entered || c.terminal) return {scan:false,routes:[]};
    const seen=new Set([c.to]), routes=[], passive=[];
    for (const caller of possible) {
      const source=plan.handlers.find(k=>k.from===c.to && k.event===caller);
      if (!source) {
        requireThat(!Object.hasOwn(states[c.to].on,caller),"Missing replay handler in "+c.to);
        const action=states[c.to].defer.includes(caller)?"defer":"ignore";
        passive.push({caller,action});
        continue;
      }
      requireThat(source.line===states[c.to].on[caller] && !source.ambient.cancel &&
        !source.ambient.bind,"Unsupported caller dispatch in "+c.to);
      for (const r of source.routes) {
        const {to,entered,line}=r, terminal=m.terminalTags.has(to);
        const requests=r.sends.map(({operation,line,kind,when})=>{
          requireThat(when==="true","Conditional replay request");
          return {operation,line,kind};
        });
        requireThat(!r.localReplies.length && (entered || to===c.to),"Unexpected replay effect");
        // Only the same-clock proof can justify repeated entries with
        // the entire original payload and deadline. No reply request
        // may be cancelled implicitly by such a step.
        const renewal=renewals && entered && to===c.to;
        let retain;
        if (renewal) {
          requireThat(possible.length===1 && !issued(c).length && !requests.length && c.arm &&
            same(plan.entryTimers.find(t=>t.state===to),{state:to,...c.arm}),
            "Need a repeated alarm without intervening work");
        } else if (entered) {
          requireThat(!seen.has(to) && (terminal || states[to] &&
            possible.every(k=>!Object.hasOwn(states[to].on,k))),"Another handler or entry can run in "+to);
          seen.add(to);
          retain=possible.filter(k=>terminal || states[to].defer.includes(k));
        }
        const timer=entered && plan.entryTimers.find(t=>t.state===to);
        requireThat(!entered || states[to]?.timer===timer?.event,"Incomplete replay alarm");
        routes.push({caller,to,entered,line,terminal,requests,...retain && {retain},...renewal && {renewal},
          ...timer && {arm:{event:timer.event,delayMs:timer.delayMs}}});
      }
    }
    const closure=claim.fifo.closure.find(x=>x.from===c.to)?.states;
    requireThat(closure && same([...seen].sort(),[...closure].sort()),"Unaccounted replay destination");
    requireThat(!passive.length || !routes.some(r=>r.entered),"Passive caller before another entry");
    return {scan:true,routes,...passive.length && {passive}};
  });
}

// Position zero denotes the reply. A positive position counts from
// the front of the original inbox. No worker runs inside the commit.
// Pick an arbitrary position mark and its kind. Unvisited items are
// still buffered. Each step only changes membership for that position.
// FIFO order plus membership for every position gives the exact subsequence,
// even for two equal payloads or a mix of ignoring and deferring.
function induction(c,g,kinds,ask) {
  const places=[c,...exits(g)], start=issued(c).length;
  // `first` marks the first state change, `last` the last renewal
  // before it. Zero names the alarm installed by the reply itself.
  const renew=g.routes.some(r=>r.renewal);
  if (renew) requireThat(g.scan && !g.passive && kinds.length===1 && c.arm && !start &&
    g.routes.every(r=>!r.renewal || r.to===c.to && r.entered && !r.requests.length && same(r.arm,c.arm)),
    "Changed FIFO renewal");
  const fields=["taken","place","first","issued","pending","issuer","alarm","held"];
  if (renew) fields.push("last");
  const invoke=args=>"(inv "+args.join(" ")+")";
  const at=j=>"(= place "+j+")";
  const retained=c.entered ? c.arm?0:-1 : -2;
  const numeral=n=>n<0?"(- "+(-n)+")":n;
  const index=kind=>{
    const i=kinds.indexOf(kind);
    requireThat(i>=0,"Unlisted FIFO input");
    return "(= kind "+i+")";
  };
  const retainedKinds=(g.passive??[]).filter(x=>x.action==="defer").map(x=>index(x.caller));
  const keep=(s,j)=>j?and(["(> mark first)",or(s.retain.map(index))]):or(retainedKinds);
  const holds=condition=>"(= held (ite "+condition+" 1 0))";
  const sameAt=places.map((s,j)=>{
    const q=issued(s).length;
    return and([at(j),j?"(<= 1 first taken)":"(= first 0)",
      ...renew?[j?"(and (<= 0 last) (< last first))":"(<= 0 last taken)"]:[],
      ...canStay(g)?[]:[j?"(= first 1)":"(= taken 0)"],
      ...s.terminal?["(= taken first)"]:[],
      "(= issued "+(j?start+q:start)+")","(= pending "+q+")",
      "(= issuer "+(j && q?"first":"0")+")",
      "(= alarm "+(j?s.arm?"first":"(- 1)":renew?"last":numeral(retained))+")",
      holds(or(["(> mark taken)",keep(s,j)]))]);
  });
  const inv=invoke(fields);
  let text="(set-logic QF_LIA)\n(declare-const n Int)\n(assert (>= n 0))\n"+
    "(declare-const mark Int)\n(assert (> mark 0))\n(declare-const kind Int)\n"+
    "(assert "+or(kinds.map(index))+")\n"+
    fields.map(k=>"(declare-const "+k+" Int)\n").join("")+
    "(define-fun inv ("+fields.map(k=>"("+k+" Int)").join(" ")+") Bool\n  "+
    and(["(<= 0 taken n)",or(sameAt)])+")\n";
  const base=invoke([0,0,0,start,start,0,numeral(retained),1,...renew?[0]:[]]);
  text+="; Base for every n. Alarm -2 keeps prior timers, -1 has none.\n"+
    ask(base,"sat")+ask("(not "+base+")","unsat");
  function step(j,k,caller,entered,count,arm,defer,renewal=false) {
    const pos="(+ taken 1)", hit="(= mark "+pos+")";
    const before=and([inv,at(j),"(< taken n)","(=> "+hit+" "+index(caller)+")"]);
    const after=invoke([pos,k,entered && !renewal?"(ite (= first 0) "+pos+" first)":"first",
      "(+ issued "+count+")",entered?count:"(+ pending "+count+")",
      count?pos:entered?0:"issuer",entered?arm?pos:"(- 1)":"alarm",
      "(ite "+hit+" "+(defer?1:0)+" held)",...renew?[renewal?pos:"last"]:[]]);
    return ask(before,"sat")+ask(and([before,"(not "+after+")"]),"unsat");
  }
  for (const r of g.routes) {
    const k=places.findIndex(s=>s.to===r.to);
    text+="; Replay L"+r.line+" · "+JSON.stringify(r)+"\n"+
      step(0,k,r.caller,r.entered,r.requests.length,r.arm,false,r.renewal);
  }
  for (const {caller,action} of g.passive??[]) {
    text+="; "+c.to+" · "+action+" "+caller+"\n"+
      step(0,0,caller,false,0,undefined,action==="defer");
  }
  for (const [j,s] of places.entries()) if (j && !s.terminal) for (const caller of kinds) {
    const defer=s.retain.includes(caller);
    text+="; "+s.to+(defer?" defers ":" ignores ")+caller+"\n"+
      step(j,j,caller,false,0,undefined,defer);
  }
  // A nonterminal scan visits every item. A terminal stops at entry.
  // Only ask about membership at a position within the original inbox.
  const stop=or(["(= taken n)",...places.flatMap((s,j)=>s.terminal || !g.scan?[at(j)]:[])]);
  const final=or(places.map((s,j)=>and([at(j),!g.scan?"(= taken 0)":s.terminal?
    "(= taken first)":!j && !canStay(g)?"(= n 0)":"(= taken n)",
    holds(!g.scan?"true":s.terminal?"(> mark first)":keep(s,j))])));
  return text+"; Missing final case or wrong membership?\n"+
    ask(and([inv,stop,"(<= mark n)","(not "+final+")"]),"unsat");
}

export function commitProof(digest,claim,graph) {
  const expected=[], kinds=claim.fifo.possible;
  function ask(x,result) { expected.push(result); return query(x); }
  const script="; "+digest+" · "+claim.state+" + "+claim.event+" · "+kinds.join(", ")+" FIFO\n"+
    claim.cells.map((c,i)=>"; Reply L"+c.line+" → "+c.to+"\n"+induction(c,graph[i],kinds,ask)).join("(reset)\n");
  return {script,expected};
}

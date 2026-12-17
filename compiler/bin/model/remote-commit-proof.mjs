// One reply and an arbitrary finite inbox of a single caller kind.
// Include every caller exit, even when its guard may be impossible.
// A successful entry must lead to a terminal or an ignoring state.
import {and,or} from "./induction-logic.mjs";
import {requireThat,same} from "./load.mjs";
import {remoteBoundary} from "./remote-fifo.mjs";
import {query} from "./reply-result.mjs";

export const issued=c=>c.requests??(c.queue?[c.queue]:[]);
export const exits=g=>g.routes.filter(r=>r.entered);
export const canStay=g=>g.routes.some(r=>!r.entered);

export function commitGraph(plan,p,h,claim) {
  requireThat(claim.fifo.possible.length===1,"Mixed caller induction open");
  const m=p.machine, states=m.source.states, [caller]=claim.fifo.possible;
  requireThat(!plan.gaps.length && !m.local && !m.keyedReplies?.size && !h.ambient.cancel &&
    same(remoteBoundary(plan,p,h),claim.fifo),"Incomplete replay inventory");
  return claim.cells.map(c=>{
    if (!c.entered || c.terminal) return {scan:false,routes:[]};
    const source=plan.handlers.find(k=>k.from===c.to && k.event===caller);
    requireThat(source && source.line===states[c.to].on[caller] && !source.ambient.cancel &&
      !source.ambient.bind,"Unsupported caller dispatch in "+c.to);
    const seen=new Set([c.to]);
    const routes=source.routes.map(r=>{
      const {to,entered,line}=r, terminal=m.terminalTags.has(to);
      const requests=r.sends.map(({operation,line,kind,when})=>{
        requireThat(when==="true","Conditional replay request");
        return {operation,line,kind};
      });
      requireThat(!r.localReplies.length && (entered || to===c.to),"Unexpected replay effect");
      if (entered) {
        requireThat(!seen.has(to) && (terminal || states[to] && !states[to].defer.includes(caller) &&
          !Object.hasOwn(states[to].on,caller)),"Another handler or entry can run in "+to);
        seen.add(to);
      }
      const timer=entered && plan.entryTimers.find(t=>t.state===to);
      requireThat(!entered || states[to]?.timer===timer?.event,"Incomplete replay alarm");
      return {to,entered,line,terminal,requests,...timer && {arm:{event:timer.event,delayMs:timer.delayMs}}};
    });
    requireThat(same([...seen],claim.fifo.closure.find(x=>x.from===c.to)?.states),"Unaccounted replay destination");
    return {scan:true,routes};
  });
}

// Position zero denotes the reply. A positive position counts from
// the front of the original inbox. Track the first entry separately
// from the most recent issuer. Entry cancels all preceding live work
// before adding its own work. No worker runs inside the transaction.
function induction(c,g,ask) {
  const places=[c,...exits(g)], start=issued(c).length;
  const fields=["taken","place","first","issued","pending","issuer","alarm"];
  const invoke=args=>"(inv "+args.join(" ")+")";
  const at=j=>"(= place "+j+")";
  const retained=c.entered ? c.arm?0:-1 : -2;
  const numeral=n=>n<0?"(- "+(-n)+")":n;
  const sameAt=places.map((s,j)=>{
    const q=issued(s).length;
    return and([at(j),j?"(<= 1 first taken)":"(= first 0)",
      ...canStay(g)?[]:[j?"(= first 1)":"(= taken 0)"],
      ...s.terminal?["(= taken first)"]:[],
      "(= issued "+(j?start+q:start)+")","(= pending "+q+")",
      "(= issuer "+(j && q?"first":"0")+")",
      "(= alarm "+(j?s.arm?"first":"(- 1)":numeral(retained))+")"]);
  });
  const inv=invoke(fields);
  let text="(set-logic QF_LIA)\n(declare-const n Int)\n(assert (>= n 0))\n"+
    fields.map(k=>"(declare-const "+k+" Int)\n").join("")+
    "(define-fun inv ("+fields.map(k=>"("+k+" Int)").join(" ")+") Bool\n  "+
    and(["(<= 0 taken n)",or(sameAt)])+")\n";
  const base=invoke([0,0,0,start,start,0,numeral(retained)]);
  text+="; Base for every n. Alarm -2 keeps prior timers, -1 has none.\n"+
    ask(base,"sat")+ask("(not "+base+")","unsat");
  function step(j,k,entered,count,arm) {
    const before=and([inv,at(j),"(< taken n)"]), pos="(+ taken 1)";
    const after=invoke([pos,k,entered?"(ite (= first 0) "+pos+" first)":"first",
      "(+ issued "+count+")",entered?count:"(+ pending "+count+")",
      count?pos:entered?0:"issuer",entered?arm?pos:"(- 1)":"alarm"]);
    return ask(before,"sat")+ask(and([before,"(not "+after+")"]),"unsat");
  }
  for (const r of g.routes) {
    const k=places.findIndex(s=>s.to===r.to);
    text+="; Replay L"+r.line+" · "+JSON.stringify(r)+"\n"+step(0,k,r.entered,r.requests.length,r.arm);
  }
  for (const [j,s] of places.entries()) if (j && !s.terminal)
    text+="; "+s.to+" ignores the rest\n"+step(j,j,false,0);
  // A nonterminal scan must exhaust the queue. At a terminal, exactly
  // the prefix ending at the first entry was removed. A stay never scans.
  const stop=or(["(= taken n)",...places.flatMap((s,j)=>s.terminal || !g.scan?[at(j)]:[])]);
  const final=or(places.map((s,j)=>and([at(j),!g.scan?"(= taken 0)":s.terminal?
    "(= taken first)":!j && !canStay(g)?"(= n 0)":"(= taken n)"])));
  return text+"; Missing final case?\n"+ask(and([inv,stop,"(not "+final+")"]),"unsat");
}

export function commitProof(digest,claim,graph) {
  const expected=[];
  function ask(x,result) { expected.push(result); return query(x); }
  const script="; "+digest+" · "+claim.state+" + "+claim.event+" · "+claim.fifo.possible[0]+" FIFO\n"+
    claim.cells.map((c,i)=>"; Reply L"+c.line+" → "+c.to+"\n"+induction(c,graph[i],ask)).join("(reset)\n");
  return {script,expected};
}

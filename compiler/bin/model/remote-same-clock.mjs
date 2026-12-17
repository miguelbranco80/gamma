// Deferred callers see the clock and start context of the reply.
// Until a change of state, prove each stay or renewal preserves the
// reply's entire payload. After a change the graph admits no handler.
import {checkEarly as check} from "./early-input-run.mjs";
import {layoutCheck} from "./event-options.mjs";
import {eventRule} from "./event-rules.mjs";
import {valueAt} from "./event-values.mjs";
import {and,or} from "./induction-logic.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat,same} from "./load.mjs";
import {commitGraph} from "./remote-commit-proof.mjs";
import {matchesCondition} from "./reply-conditions.mjs";
import {query} from "./reply-result.mjs";

const keys=(vars,pattern)=>Object.keys(vars).filter(k=>pattern.test(k)).sort();
const frame=h=>keys(h.vars,/^now$|^start(?:\.|$)/);
const eq=(x,y)=>"(= "+x+" "+y+")";
const targets=(goals,examples,i)=>[...new Set(goals.filter(g=>examples[g.example].target.i===i).map(g=>g.tag))];

// The ordinary event rule proves all caller cases on arbitrary typed
// snapshots. The extra pair of queries links the two handlers, checking
// both that a caller can run and that no forbidden exit or edit can occur.
export function sameClockProof(plan,p,claim,goals,examples) {
  const h=plan.handlers.find(k=>k.from===claim.state && k.event===claim.event);
  const graph=commitGraph(plan,p,h,claim,{renewals:true}), [event]=claim.fifo.possible;
  requireThat(!claim.peer && !claim.boundary.emits && claim.fifo.possible.length===1 &&
    !Object.keys(h.slots).length && goals.length,
    "Need a single caller and a complete initial snapshot");
  const steps=[];
  let body="";
  for (const [i,g] of graph.entries()) {
    const c=claim.cells[i], start=h.routes[c.index];
    const excluded=targets(goals,examples,i);
    requireThat(excluded.every(tag=>tag!==c.to && g.routes.some(r=>r.to===tag)),
      "Missing witness for the receiving state or a direct reply exit");
    if (!g.routes.length) continue;
    const k=plan.handlers.find(x=>x.from===c.to && x.event===event);
    const saved=keys(k.vars,/^saved(?:\.|$)/), context=frame(k);
    layoutCheck(p.layout,k,{saved:p.layout.states[p.machine.version][c.to],input:p.layout.events[event],
      start:["record",p.layout.context],now:"Instant"},true);
    requireThat(!Object.keys(k.slots).length && same(saved,Object.keys(start.updates).sort()) &&
      same(frame(h),context) && context.includes("now") && context.every(f=>h.shape[f]===k.shape[f]),
      "Missing replay fields or clock");
    const {claim:rule,script}=eventRule(plan,p,k);
    // Presentation order can put a mismatch first. Use the actual
    // source ordinal when checking assignments and queued work.
    requireThat(!rule.excluded && rule.cells.length===k.routes.length &&
      new Set(rule.cells.map(x=>x.index)).size===k.routes.length && rule.cells.every(x=>
      !x.unknown.length && !x.options && !x.tags && !x.calculation && !x.selection &&
      !x.requests && !x.reply && k.routes[x.index].sends.length===Number(!!x.queue) &&
      (x.to!==c.to || !x.queue && same(saved,Object.keys(k.routes[x.index].updates).sort()))),
      "Need complete scalar caller rules without work on stays or renewals");
    const linked=and([h.domain,h.valid,start.when,k.domain,k.valid,
      ...context.map(f=>eq(k.vars[f],h.vars[f])),...saved.map(f=>eq(k.vars[f],start.updates[f]))]);
    const bad=k.sites.map(s=>and([s.when,"(not "+s.safe+")"]));
    for (const r of k.routes) {
      if (excluded.includes(r.to)) bad.push(r.when);
      if (r.to===c.to) for (const field of saved)
        bad.push(and([r.when,"(distinct "+r.updates[field]+" "+k.vars[field]+")"]));
    }
    steps.push({i,rule,excluded});
    body+="(reset)\n"+script+"(reset)\n"+plan.smt+
      "; Same clock and saved values · "+claim.event+" L"+c.line+" then "+event+" L"+k.line+"\n"+
      "; From "+c.to+" exclude caller exits to "+JSON.stringify(excluded)+" and changes before leaving\n"+
      query(linked)+query(and([linked,or(bad)]));
  }
  requireThat(steps.length,"No linked caller");
  return {body,clock:{graph,steps}};
}

export const clockAnswers=({steps})=>steps.flatMap(({rule})=>[
  ...rule.cells.map(()=>"sat"),"unsat","sat","unsat"]);

// Evaluate the caller equations against the reply's original snapshot,
// even when a later entry would hide an erroneous stay.
export function checkClock(row) {
  const {claim,examples,buffered,commit,fifoExclusions:{clock:{graph,steps},goals}}=row;
  const [event]=claim.fifo.possible;
  const needed=new Set(steps.flatMap(({rule,excluded})=>rule.cells.filter(c=>!excluded.includes(c.to))));
  check(claim.fifo.possible.length===1 && graph.length===claim.cells.length &&
    (!commit || commit.status==="open" || same(graph,commit.graph)) &&
    same(steps.map(s=>s.i),graph.flatMap((g,i)=>g.routes.length?[i]:[])) &&
    goals.every(g=>steps.some(s=>s.i===examples[g.example].target.i && s.excluded.includes(g.tag))) &&
    steps.every(({i,rule,excluded})=>rule.event===event && rule.state===claim.cells[i].to &&
      same(excluded,targets(goals,examples,i)) &&
      excluded.every(tag=>tag!==rule.state && rule.cells.some(c=>c.to===tag)) &&
      same(rule.cells.toSorted((a,b)=>a.index-b.index).map(x=>[x.index,x.to,x.line,x.entered]),
        graph[i].routes.map((r,j)=>[j,r.to,r.line,r.entered]))),
    "Changed same-clock caller inventory");
  for (const t of [...buffered,...commit?.extended??[]]) {
    const e=examples[t.example], now=e.inputs.at(-1).atMs;
    const step=steps.find(s=>s.i===e.target.i);
    let entry;
    for (const d of t.batch.order.slice(1)) {
      check(d.atMs===now && d.input.kind===event && !step?.excluded.includes(d.next.tag),
        "Changed replay clock, input or excluded state");
      if (!step || entry) {
        check((d.ignored || d.deferred) && same(entry??e.state,d.next) && !d.queued.length,
          "Changed payload on passive replay");
        continue;
      }
      const vars={now,start:e.context,saved:e.state.value,input:d.input.payload};
      const hits=step.rule.cells.filter(c=>!c.condition || matchesCondition(c.condition,vars));
      check(!d.ignored && !d.deferred && hits.length===1,"Different replay dispatch");
      const [c]=hits, q=t.outbox.find(r=>r.attemptId===d.queued[0]);
      needed.delete(c);
      check(c.to===d.next.tag && c.entered===d.entered && (c.to!==e.state.tag || same(d.next,e.state)) &&
        d.queued.length===Number(!!c.queue) && (!c.queue || q?.kind===c.queue.operation &&
          (q.safeUntilMs!=null)===c.values.some(v=>v.field==="safeUntil")),"Different replay decision");
      const actual={saved:d.next.value,sent:q?.payload,timeout:q?.timeoutMs,safeUntil:q?.safeUntilMs};
      for (const {field,value} of c.values) {
        const expected=valueAt(value,{...vars,sent:q?.payload});
        check(expected!==undefined && observed(actual,field)===expected,"Different replay "+field);
      }
      if (c.to!==e.state.tag) entry=d.next;
    }
    check(same(entry??e.state,t.state),"Different final replay value");
  }
  requireThat(!needed.size,"Missing SQLite witness for a live caller exit");
}

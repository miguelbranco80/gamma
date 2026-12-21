// Between two entries, the only changes to this queue are single reply
// retirements. Test every order of those retirements. Equal operations
// still have distinct slots. A new entry starts the argument over again.
import {and,or} from "./induction-logic.mjs";
import {callerTable} from "./caller-actions.mjs";
import {requireThat,same} from "./load.mjs";
import {copy,link,saved} from "./order-formula.mjs";
import {rename} from "./source-prefix.mjs";
import {decisions} from "../core/graph.mjs";

const bytes=16<<20;
const query=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";

// Requires the complete standalone, nondeferring inventory checked by
// callerTable. No caller, alarm, ignored answer or explicit cancellation
// can intervene. A failed transaction consumes no slot. Recovery either
// changes the generation of an existing slot or delivers a typed answer.
export function batchQuestion(p,plan) {
  const graph=decisions(plan);
  const table=callerTable(plan,p);
  if (table.callers.length || plan.timers.length || p.machine.inputs.timers.size ||
      plan.handlers.some(h=>h.ambient?.cancel!==null || h.routes.some(r=>!r.entered && r.sends.length))) return;
  const batches=[], rows=[], checks=[];
  let copies=1,steps=0;
  for (const {h,r,route} of graph.edges) {
    if (!r.entered || table.finals.includes(r.to)) continue;
    if (!r.sends.length || r.sends.length>4 || r.sends.some(s=>s.when!=="true")) return;
    const state=r.to, slots=[];
    for (const {operation} of r.sends) {
      const replies=Object.keys(p.layout.operations[operation].replies).map(tag=>operation+"::"+tag).sort();
      const legal=[...p.machine.inputs.replies].filter(k=>k.startsWith(operation+"::")).sort();
      if (!legal.length || !same(replies,legal) ||
          legal.some(event=>!plan.handlers.some(f=>f.from===state && f.event===event))) return;
      slots.push({operation,replies});
      if (!rows.some(s=>s.tag===state && s.live[0]===operation)) rows.push({tag:state,flags:{},live:[operation]});
    }
    copies=Math.max(copies,slots.length+1);
    const paths=[], bad=[];
    function visit(left,prior,path,terms) {
      if (!left.length) {
        requireThat(++steps<=4096,"Too many outstanding reply orders");
        paths.push(path);
        bad.push(and(terms));
        return;
      }
      const i=path.length+1;
      for (const slot of left) for (const event of slots[slot].replies) {
        requireThat(++steps<=4096,"Too many outstanding reply orders");
        const node=graph.nodes.find(({h})=>h.from===state && h.event===event);
        const actual=copy(node.h,i);
        for (const [index,stay] of actual.routes.entries()) if (!stay.entered) {
          // Clocks, argument data and replies are unrestricted. Link
          // only projected total fields written by the preceding step.
          const matches=link(actual.vars,prior.updates,k=>saved(k) && !k.includes("#"));
          visit(left.filter(j=>j!==slot),stay,[...path,{slot,event,line:stay.line}],
            [...terms,rename(node.edges[index].route,i),matches]);
        }
      }
    }
    const entry=copy(h,0).routes[h.routes.indexOf(r)];
    visit([...slots.keys()],entry,[],[rename(route,0)]);
    checks.push("; Empty after stays in "+state+" entered at L"+r.line+"?\n"+query(or(bad)));
    batches.push({from:h.from,event:h.event,state,line:r.line,slots,paths});
  }
  if (!batches.length) return;
  requireThat(copies*plan.smt.length<=bytes,"Batch header too large");
  const starts=graph.edges.filter(e=>e.h.from===null).map(e=>e.route);
  const script="; Remaining work on entry and after every reply · "+plan.digest+"\n"+
    Array.from({length:copies},(_,i)=>rename(plan.smt,i)).join("\n")+
    query(rename(or(starts),0))+checks.join("");
  return {script,rows,batches};
}

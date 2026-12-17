// The marked-position proof accounts for which inputs can still act.
// This second induction tracks their values, up to the first entry.
// The arbitrary previous update belongs to the reference calculation,
// independently of the actual saved fields used by a generated handler.
import {valueTerm} from "./event-values.mjs";
import {and,or} from "./induction-logic.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {conditionTerm} from "./reply-conditions.mjs";
import {query} from "./reply-result.mjs";

const eq=(x,y)=>"(= "+x+" "+y+")";
const no=t=>"(not "+t+")";
const sorted=o=>Object.keys(o).sort();
const active=h=>and([h.domain,h.valid]);
const unsafe=h=>h.sites.map(s=>and([s.when,no(s.safe)]));
const context=h=>sorted(h.vars).filter(k=>k==="now" || /^start(?:\.|$)/.test(k));

export function prefixProof(digest,claim,graph,prefix) {
  const {source:{reply:h,callers,smt,strings},base,update,select}=prefix;
  const [c]=claim.cells, [g]=graph;
  const saved=v=>/^saved(?:\.|$)/.test(v.field);
  const passive=g.passive??[], sent=prefix.sent??[];
  const kinds=claim.fifo.possible.filter(event=>!passive.some(x=>x.caller===event));
  const mixed=claim.fifo.mixed?.find(x=>x.tag===c.to)?.actions;
  requireThat(g.scan && graph.length===1 && !g.fold && h.event===claim.event && !c.requests &&
    h.from===claim.state && same(base,c.values.filter(saved)) && same(sent,c.values.filter(v=>!saved(v))) &&
    passive.length+kinds.length===claim.fifo.possible.length &&
    passive.every(({caller,action})=>["defer","ignore"].includes(action) &&
      mixed?.some(x=>x.event===caller && x.action===action)) &&
    (!select || !passive.length && !c.queue && !c.arm) && callers.length &&
    same(callers.map(k=>k.event),kinds) &&
    same([update,select].filter(Boolean).map(x=>x.event).sort(),[...kinds].sort()) &&
    same(g.routes.map(r=>[r.caller,r.to,r.entered,r.line,r.requests]),callers.flatMap(k=>
      k.routes.map(r=>[k.event,r.to,r.entered,r.line,r.sends.map(({operation,kind,line})=>({operation,kind,line}))]))),
    "Changed FIFO prefix inventory");
  const expected=[];
  let script="; FIFO values · "+digest+" · "+hash(JSON.stringify([claim,graph,prefix]))+"\n"+smt;
  const term=(h,v)=>valueTerm(v.value,v.type,h,strings);
  const initial=Object.fromEntries(base.map(v=>[v.field,term(h,v)]));
  const compare=(actual,model)=>{
    requireThat(same(sorted(actual),sorted(model)),"Incomplete FIFO output fields");
    return sorted(actual).map(k=>no(eq(actual[k],model[k])));
  };
  function prove(label,before,bad) {
    script+="; "+label+"\n"+query(before)+query(and([before,or(bad)]));
    expected.push("sat","unsat");
  }
  const [first]=h.routes;
  requireThat(first.sends.length===Number(!!c.queue) && !!sent.length===!!c.queue,
    "Different initial FIFO request inventory");
  const errors=[no(first.when),...unsafe(h),...compare(first.updates,initial)];
  if (c.queue) {
    const [s]=first.sends;
    requireThat(s.when==="true" && !s.safeUntil && same(c.queue,{operation:s.operation,kind:s.kind,line:s.line}),
      "Different initial FIFO request");
    const issued=Object.fromEntries(sent.map(v=>[v.field,term(h,v)]));
    errors.push(...compare({...s.fields,timeout:s.timeout},issued));
  }
  // A committed entry with an alarm necessarily has a representable
  // deadline. All safety checks, including the emitted timer site,
  // must follow independently from that boundary and the input domain.
  let admitted=active(h);
  if (c.arm) {
    requireThat(h.vars.now && Number.isSafeInteger(c.arm.delayMs) && c.arm.delayMs>=0 &&
      h.sites.some(s=>s.kind==="timer"),"Missing receiver alarm");
    const due="(+ "+h.vars.now+" "+c.arm.delayMs+")";
    admitted=and([admitted,"(<= (- 9007199254740991) "+due+" 9007199254740991)"]);
  }
  prove("Initial state from "+h.event,admitted,errors);
  const current={...initial}, write=callers.find(k=>k.event===update?.event);
  let afterUpdate;
  if (write) {
    script+="(declare-const seen Bool)\n";
    const last={...write,vars:{...write.vars}};
    for (const key of context(h)) last.vars[key]=h.vars[key];
    let n=0;
    for (const key of sorted(last.vars)) if (/^input(?:\.|$)/.test(key)) {
      const id=last.vars[key]="earlier"+(n++);
      script+="(declare-const "+id+(last.shape[key]==="Bool"?" Bool":" Int")+")\n";
    }
    afterUpdate={...initial};
    for (const v of update.values) {
      const key=v.field;
      requireThat(initial[key] && v.value.key?.split(".")[0]!=="saved","Non-replacing FIFO input");
      current[key]="(ite seen "+term(last,v)+" "+initial[key]+")";
      afterUpdate[key]=term(write,v);
    }
  }
  for (const k of callers) {
    const frame=context(h);
    requireThat(same(frame,context(k)) && frame.every(f=>h.shape[f]===k.shape[f]),"Unlinked FIFO start");
    const before=and([admitted,active(k),...frame.map(f=>eq(k.vars[f],h.vars[f])),
      ...sorted(current).map(f=>eq(k.vars[f],current[f]))]);
    if (k===write) {
      const [r]=k.routes;
      requireThat(k.routes.length===1 && !r.entered && !r.sends.length && r.to===c.to,"Changed FIFO update");
      prove(k.event+" replaces the previous update",before,
        [no(r.when),...unsafe(k),...compare(r.updates,afterUpdate)]);
      continue;
    }
    const model={...k,vars:{...k.vars,...current}};
    const hit=select.tests.length?conditionTerm(model,{all:select.tests},strings):"true";
    requireThat(k.event===select.event && k.routes.length<=2 &&
      k.routes[select.index]?.entered,"Missing first matching caller");
    const bad=[...unsafe(k)];
    for (const [i,r] of k.routes.entries()) {
      const enters=i===select.index;
      if (!enters) {
        requireThat(!r.entered && !r.sends.length,"Unexpected FIFO entry");
        bad.push(no(eq(r.when,no(hit))),and([r.when,or(compare(r.updates,current))]));
        continue;
      }
      const [s]=r.sends;
      requireThat(r.to===select.to && r.sends.length===1 && s.when==="true" && !s.safeUntil &&
        same(select.queue,{operation:s.operation,kind:s.kind,line:s.line}),"Different selected request");
      const actual={...r.updates,...s.fields,timeout:s.timeout};
      const predicted=Object.fromEntries(select.values.map(v=>[v.field,term(model,v)]));
      bad.push(no(eq(r.when,hit)),and([r.when,or(compare(actual,predicted))]));
    }
    if (k.routes.length===1) bad.push(no(hit));
    prove(k.event+" selects the first matching request or preserves the prefix",before,bad);
    for (const r of k.routes) {
      script+="; Nonempty typed exit L"+r.line+"\n"+query(and([before,r.when]));
      expected.push("sat");
    }
  }
  return {script,expected};
}

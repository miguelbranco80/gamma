// Compare the next state of this decision with one of its new commands.
// A common declared type suggests a question. The fields must be present
// on both sides of the generated wire schema and of the checked exit.
import {and,or} from "./induction-logic.mjs";
import {requireThat,wireKey} from "./load.mjs";
import {leaves,named,project} from "./whole-record.mjs";

const wire=key=>key.split(".").map(wireKey).join(".");
export function recordEquations(row,c,{path,type}) {
  function read(values,key) {
    const matches=values.filter(v=>wire(v.field)===key+"."+path && v.type===type);
    requireThat(matches.length===1 && matches[0].value,"Missing record equation");
    return matches[0].value;
  }
  return [read(c.values,"saved"+row.next.slice(4)),read(c.requests?.[row.ordinal].values??c.values,row.sent)];
}

export function* recordPairs(plan,p,h,rule,gaps) {
  const {layout,machine:m}=p;
  requireThat(h && h.line===rule.line && m.source.states[h.from]?.on[h.event]===h.line &&
    (m.inputs.events.has(h.event) || m.inputs.replies.has(h.event)),"Different record handler");
  for (const [index,r] of h.routes.entries()) {
    const cells=rule.claim.cells.filter(c=>c.index===index);
    if (!cells.length || !r.sends.length ||
        !r.sends.every(s=>s.when==="true" && ["read","write"].includes(s.kind))) continue;
    const dest=plan.states.find(x=>x.tag===r.to);
    const after=named(layout,layout.states[m.version][r.to],"next");
    for (const [ordinal,s] of r.sends.entries()) {
      const op=layout.operations[s.operation];
      const request=c=>c.requests?.[ordinal]??c.queue;
      requireThat(op?.mode===s.kind && cells.every(c=>c.to===r.to && c.line===r.line &&
        c.entered===r.entered && (c.requests?.length??Number(!!c.queue))===r.sends.length &&
        request(c).operation===s.operation && request(c).kind===s.kind && request(c).line===s.line),
        "Different ordered record requests");
      const args=named(layout,op.payload,"sent"), covered=[];
      for (const [record,next] of after) {
        const sent=args.get(record);
        if (!next || !sent) continue;
        // A comparison of an enclosing record already checks this
        // entire nested pair when the suffixes are identical.
        if (covered.some(([a,b])=>next.startsWith(a+".") && sent===b+next.slice(a.length))) continue;
        try {
          const schema=leaves(layout,record), saved="saved"+next.slice(4);
          const left=project(schema,r.updates,dest.shape,saved);
          const right=project(schema,s.fields,s.shape,sent);
          const fields=[...schema].map(([path,type])=>({path,type,next:left.get(path).term,sent:right.get(path).term}));
          for (const c of cells) for (const f of fields) recordEquations({next,sent,ordinal},c,f);
          covered.push([next,sent]);
          yield {state:h.from,event:h.event,line:h.line,index,to:r.to,ordinal,site:s.line,
            operation:s.operation,kind:s.kind,record,next,sent,fields};
        } catch (e) { gaps.add(e.message.slice(0,100)); }
      }
    }
  }
}

// Identical typed terms already have checked equations for each output.
// A different pair of terms can still agree under the exit condition.
export function recordQuestion(plan,h,row) {
  const r=h.routes[row.index], s=r.sends[row.ordinal];
  const changes=row.fields.filter(f=>f.next!==f.sent);
  if (!changes.length) return;
  const different=or(changes.map(f=>"(distinct "+f.next+" "+f.sent+")"));
  const domain=and([h.domain,h.valid,r.when,s.when]);
  const script=plan.smt+"; "+row.state+" on "+row.event+" L"+row.line+" exit "+(row.index+1)+
    " vs "+s.operation+" L"+s.line+" request "+(row.ordinal+1)+"\n"+
    changes.map(f=>"; "+row.next+"."+f.path+" = "+f.next+", "+row.sent+"."+f.path+" = "+f.sent+"\n").join("")+
    "(assert "+domain+")\n(check-sat)\n; Can any field differ?\n(assert "+different+")\n(check-sat)\n";
  return {script,goal:and([r.when,s.when,different])};
}

// A fresh create has one input record. Machine parameters survive in
// context, init parameters need not. Both are available at this decision.
import {checkOptions} from "./event-options.mjs";
import {decisionCases} from "./event-rules.mjs";
import {requireThat,same} from "./load.mjs";

function supplied(row) {
  const fields=Object.entries(row).map(([k,v])=>[k.replace(/^init\./,"start."),v]);
  const names=Object.fromEntries(fields);
  requireThat(Object.keys(names).length===fields.length,"Ambiguous start arguments");
  return names;
}

function initial(plan,p) {
  const [h,other]=plan.handlers.filter(h=>h.from===null), m=p.machine;
  requireThat(plan.digest && plan.digest===p.info.digest && !plan.gaps.length && !other &&
    h?.event===null && h.line===m.source.init && h.domain && h.valid &&
    h.routes.length>0 && h.routes.length<=8,"Incomplete start inventory");
  const direct=h.routes.length===1;
  requireThat(!direct || h.routes[0].when==="true","Conditional initial exit");
  requireThat(m.local?.role!=="writer","A Writer must start from an assigned queue");
  requireThat(!m.local || direct && m.local.role==="task" && m.source.task,"Unsupported local start");
  requireThat(!m.keyedReplies?.size && !h.ambient.bind && !h.ambient.cancel,
    "Keyed, bound or cancelled work at start");
  const timers=new Map(plan.entryTimers.map(t=>[t.state,t]));
  for (const r of h.routes) {
    const dest=plan.states.find(x=>x.tag===r.to), alarm=timers.get(r.to);
    requireThat(dest && dest.terminal===m.terminalTags.has(r.to) &&
      (dest.terminal || Object.hasOwn(m.source.states,r.to)) && r.entered && r.when &&
      (m.source.states[r.to]?.timer??null)===(alarm?.event??null) &&
      (!alarm || Number.isSafeInteger(alarm.delayMs) && alarm.delayMs>=0),
      "Different initial state or timer");
    requireThat(!r.localReplies.length && r.sends.length<=4 && r.sends.every(s=>s.when==="true" &&
      ["read","write"].includes(s.kind) && p.layout.operations[s.operation]?.mode===s.kind),
      "Unsupported or conditional start effects");
  }
  return {timers,h:{...h,shape:supplied(h.shape),slots:supplied(h.slots),vars:supplied(h.vars)}};
}

const issued=k=>k==="timeout" || k==="safeUntil" || k==="sent" || k.startsWith("sent.");
function split(c) {
  const {queue,values,unknown,options=[],...rest}=c;
  requireThat(!c.selection,"Unexpected prior state at start");
  const part=send=>({values:values.filter(v=>issued(v.field)===send),unknown:unknown.filter(k=>issued(k)===send),
    options:options.filter(v=>issued(v.field)===send)});
  return {state:{...rest,...part(false)},request:queue && {queue,...part(true)}};
}

// Project just the nth request, never a different subset of branches.
// The original declaration order, route identity and all the other
// effects are checked before reassembling the positional request list.
export function startRule(plan,p) {
  const {h,timers}=initial(plan,p);
  const width=Math.max(1,...h.routes.map(r=>r.sends.length));
  const scripts=[],expected=[];
  let cells,boundary;
  for (let i=0;i<width;i++) {
    const view={...h,routes:h.routes.map(r=>({...r,sends:r.sends.slice(i,i+1)}))};
    const omitted=checkOptions(plan,p,view);
    const proof=decisionCases(plan,p,view,{timer:false,timers,omitted});
    const label=view.routes.some(r=>r.sends.length)?"Start request position "+(i+1):"No initial request";
    scripts.push("; "+label+"\n"+proof.script);
    expected.push(...proof.expected);
    const rows=proof.claim.cells.map(split);
    if (!cells) {
      cells=rows.map(({state})=>({...state,requests:[]}));
      boundary=proof.claim.boundary;
    }
    requireThat(rows.length===cells.length,"Different start partitions");
    for (const [j,{state,request}] of rows.entries()) {
      const {requests,...prior}=cells[j];
      requireThat(same(prior,state),"Changed initial state or condition");
      if (request) {
        const s=h.routes[state.index].sends[i];
        requireThat(requests.length===i && request.queue.line===s.line,"Missing initial operation");
        requests.push(request);
      }
    }
  }
  requireThat(cells.length && new Set(cells.map(x=>x.index)).size===cells.length &&
    cells.every(c=>c.requests.length===h.routes[c.index].sends.length),"Incomplete initial effects");
  const claim={line:h.line,cells,...h.routes.length===1 && {direct:true},...boundary && {boundary}};
  return {h,claim,script:scripts.join("(reset)\n"),expected};
}

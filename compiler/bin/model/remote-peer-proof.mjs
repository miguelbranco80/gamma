// The decision proof concerns one side of a bound transaction. A task
// queues a subject in local_calls. A Writer can answer its current caller
// in the same commit as a new remote send. The nested caller decision is
// exercised separately by SQLite. No host verifier is a premise here.
import {checkOptions} from "./event-options.mjs";
import {decisionCases} from "./event-rules.mjs";
import {suggestValues,valueTerm} from "./event-values.mjs";
import {requireThat,same,wireKey} from "./load.mjs";
import {payload,wrong} from "./reply-result.mjs";
import {remoteCaller} from "./reply-table-local.mjs";

// The call's one parameter is named in Gamma and passed unwrapped on
// the wire. Check every actual subject leaf under that parameter name.
export function argumentsOf(p,h) {
  const {layout}=p, operations={...layout.operations};
  let name;
  for (const {sends} of h.routes) for (const s of sends) if (s.kind==="local") {
    const fields=Object.keys(s.shape), key=fields[0]?.split(".")[1];
    requireThat(key && (!name || name===key) && !Object.keys(s.slots).length &&
      fields.every(k=>k==="sent."+key || k.startsWith("sent."+key+".")) &&
      s.timeout===undefined && s.safeUntil===undefined,"Incomplete local call parameter");
    name=key;
    const op=layout.operations[s.operation];
    operations[s.operation]={...op,payload:["record",{[wireKey(name)]:op.payload}]};
  }
  return {...p,layout:{...layout,operations}};
}

// localReplies counts replies on the independent structural traversal.
// The event projection retains the argument terms and the number of
// preceding sends. Reconstruct the expected types from the wire schema.
function answer(p,r) {
  const [source]=r.localAnswers, {operation,reply}=p.machine.local;
  const op=p.layout.operations[operation], {line,before}=source;
  requireThat(source.operation===operation && Number.isSafeInteger(line) && line>0 &&
    Number.isSafeInteger(before) && before>=0 && before<=r.sends.length,"Changed local reply site");
  const fields=[];
  for (const [root,type] of [["subject",op.payload],["answer",op.replies[reply.split("::")[1]]]]) {
    const schema=payload(p.layout,type);
    requireThat(schema.size && schema.size===Object.keys(source[root]).length,"Incomplete local reply");
    for (const [field,term] of Object.entries(source[root])) {
      const [role,...parts]=field.split("."), key=parts.map(k=>"."+wireKey(k)).join("");
      requireThat(role===root && schema.has(key) && term,"Missing or ambiguous local reply field");
      fields.push({field,type:schema.get(key),term});
      schema.delete(key);
    }
  }
  requireThat(fields.length<=48,"Oversized local reply");
  return {site:{operation,line,before},fields};
}

function transfers(plan,p) {
  function describe(h,r) {
    const {site,fields}=answer(p,r), read=suggestValues(plan,h);
    const values=fields.map(({field,type,term})=>{
      const value=read(term,type);
      requireThat(value?.key && same(value,{key:value.key}),"Unresolved local reply field "+field);
      return {field,type,value};
    });
    return {...site,values};
  }
  function errors(h,r,c) {
    requireThat(c.reply && r.localReplies.length===1,"Missing or unexpected local reply");
    const {values,...header}=c.reply, {site,fields}=answer(p,r);
    requireThat(same(header,site) && values.length===fields.length,"Changed local reply order or fields");
    return fields.map(({field,type,term},i)=>{
      const v=values[i];
      requireThat(v.field===field && v.type===type && same(v.value,{key:v.value.key}),
        "Changed local reply assignment");
      return wrong(term,valueTerm(v.value,type,h,plan.strings));
    });
  }
  return {describe,errors};
}

function inventory(plan,p,h) {
  const m=p.machine, port=m.local, states=m.source.states, [name,tag]=h.event.split("::");
  const op=p.layout.operations[name], writer=port.role==="writer";
  const handlers=plan.handlers.filter(k=>k.from===h.from && k.event===h.event);
  requireThat(handlers.length===1 && same(h,handlers[0]) && plan.digest && p.info.digest===plan.digest &&
    !plan.gaps.length && h.line===states[h.from]?.on[h.event] && h.domain && h.valid &&
    h.routes.length && h.routes.length<=8 && m.inputs.replies.has(h.event) &&
    !m.inputs.timers.has(h.event) && !m.inputs.events.has(h.event) && ["read","write"].includes(op?.mode) &&
    Object.hasOwn(op.replies,tag) && p.layout.operations[port.operation]?.mode==="local" &&
    (writer ? !m.source.task : remoteCaller(p,name,[h])),"Incomplete paired handler or mismatched reply");
  requireThat(!m.keyedReplies?.size && !h.ambient.bind && !h.ambient.cancel &&
    Object.values(states).every(s=>!s.defer.length),"Keyed, bound, cancelled or deferred peer work");
  const timers=new Map(plan.entryTimers.map(t=>[t.state,t]));
  requireThat(timers.size===plan.entryTimers.length && timers.size===plan.timers.length &&
    plan.timers.every(t=>same(t,timers.get(t.state)) && Number.isSafeInteger(t.delayMs) && t.delayMs>=0) &&
    Object.entries(states).every(([k,s])=>(s.timer??null)===(timers.get(k)?.event??null)),"Changed peer timer inventory");
  for (const r of h.routes) {
    const state=plan.states.find(x=>x.tag===r.to);
    requireThat(state && state.terminal===m.terminalTags.has(r.to) && (state.terminal || Object.hasOwn(states,r.to)) &&
      r.when && (r.entered || r.to===h.from) && r.sends.length<=1 &&
      r.sends.every(s=>s.when==="true" && p.layout.operations[s.operation]?.mode===s.kind &&
        (["read","write"].includes(s.kind) || !writer && s.kind==="local")) &&
      r.localReplies.length===(r.localAnswers?.length??0) && (!r.localReplies.length ||
        writer && r.entered && same(r.localReplies,["true"])),"Unsupported peer exit, sends or local answers");
  }
  const omitted=checkOptions(plan,argumentsOf(p,h),h,op.replies[tag],true);
  return {timer:false,timers,omitted};
}

export function peerRule(plan,p,h,peer,proposed) {
  const inputs=inventory(plan,p,h), local=transfers(plan,p);
  function refine(plan,h,cells) {
    if (proposed) return proposed;
    return cells.flatMap(c=>{
      const r=h.routes[c.index];
      if (r.localReplies.length) c.reply=local.describe(h,r);
      // A single exit can decide an outgoing Boolean by comparing text.
      // Exercise both results, even when the saved state is identical.
      const test=c.values.find(v=>v.field.startsWith("sent.") && v.type==="Bool" &&
        ["=","distinct"].includes(v.value.formula?.[0]))?.value.formula;
      if (cells.length===1 && !c.condition && test)
        return [test,["not",test]].map(x=>({...c,condition:{rule:[x]}}));
      return [c];
    });
  }
  const result=decisionCases(plan,p,h,{...inputs,local,refine,variableDivisors:true});
  result.claim.peer=peer;
  if (result.excluded) result.claim.excluded=result.excluded;
  return result;
}

// The task may return a named outcome or enqueue a local call. A
// successful public read is about this remote commit only. Its selected
// constructor, saved field and waiting address must agree with the view.
import {formulaReader} from "./decision-formula.mjs";
import {suggestValues,valueTerm} from "./event-values.mjs";
import {and,or} from "./induction-logic.mjs";
import {requireThat,same,wireKey} from "./load.mjs";
import {conditionTerm} from "./reply-conditions.mjs";
import {replyBoundary} from "./reply-fifo.mjs";
import {remoteCaller} from "./reply-table-local.mjs";
import {solve} from "./source-prefix.mjs";

const name=f=>[f.view,...f.to].join(".");
const keys=x=>Object.keys(x).sort();
const not=x=>"(not "+x+")";
const wrong=(x,y)=>"(distinct "+x+" "+y+")";
const once=xs=>xs.length===1?xs[0]:"(= 1 (+ "+xs.map(x=>"(ite "+x+" 1 0)").join(" ")+"))";
const query=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";

function typeAt(layout,shape,parts) {
  let budget=80;
  for (;;) {
    requireThat(--budget>0,"Deep or recursive task result");
    if (typeof shape==="string" && Object.hasOwn(layout.types,shape)) shape=layout.types[shape];
    else if (shape?.[0]==="refined") shape=shape[1];
    else if (!parts.length) return shape;
    else {
      const key=wireKey(parts[0]);
      requireThat(shape?.[0]==="record" && Object.hasOwn(shape[1],key),"Missing task field "+key);
      shape=shape[1][key];
      parts=parts.slice(1);
    }
  }
}

// Enumerate all constructor bits independently of the public projection.
// A literal in a match arm does not prove that the task selected this arm.
function terminal(layout,state,t,r,data) {
  const sum=typeAt(layout,t,[]);
  requireThat(sum?.[0]==="variants" && data && typeof data==="object" && same(keys(data),keys(sum[1])),
    "Incomplete task outcome table");
  const names=keys(sum[1]);
  const bits=names.map(tag=>{
    const key="saved.#is_"+tag;
    requireThat(state.slots[key]==="Bool" && r.updates[key],"Missing outcome bit "+tag);
    return {tag,term:r.updates[key]};
  });
  const selected=bits.filter(b=>b.term==="true");
  requireThat(selected.length===1 && sum[1][selected[0].tag]===null &&
    keys(r.updates).every(k=>k.startsWith("saved.#is_")) && keys(r.updates).length===names.length,
    "Expected one payload-free saved outcome");
  return {bits,variant:selected[0].tag};
}

function source(plan,p,projection,h,r,field) {
  const {layout,machine:m}=p, slot=layout.states[m.version][r.to];
  const state=plan.states.find(s=>s.tag===r.to), label=name(field);
  const optional=field.type==="Option";
  const root=plan.replySchema.views.find(([view])=>view===field.view)?.[1];
  const publicType=typeAt(layout,root,field.to);
  requireThat(optional ? publicType?.[0]==="Option" && typeAt(layout,publicType[1],[])==="String" :
    publicType==="String" && field.type==="String","Expected public String or Option<String>");
  requireThat(state && r.views && r.entered && state.terminal===m.terminalTags.has(r.to) &&
    (state.terminal?!r.sends.length:r.sends.length===1 && r.sends[0].kind==="local"),"Different task boundary");
  const data=projection.views[label+(optional?".tag":"")]?.[r.to];
  const {bits,variant}=state.terminal?terminal(layout,state,slot,r,data):{bits:[],variant:null};
  const visible=state.terminal?data[variant]:data;
  const meta={to:r.to,line:r.line,terminal:state.terminal};
  const match=v=>v.view===field.view && v.state===r.to && v.variant===variant;
  const terms=[];
  let presence,option;
  if (optional) {
    const opts=plan.viewOptions.filter(v=>match(v) && same(v.to,field.to));
    const marker=label+".#isSome";
    presence=r.views.fields[marker];
    requireThat(opts.length===1 && opts[0].tag===visible && ["Some","None"].includes(visible) &&
      r.views.shape[marker]==="Bool" && presence,"Missing or changed public option constructor");
    meta.viewLine=opts[0].line;
    option=visible;
    if (visible==="None") {
      requireThat(state.terminal,"An unconditional None belongs to the ordinary literal check");
      return {meta,bits,variant,option,presence,terms};
    }
  }
  const k=label+(optional?".#Some":"");
  requireThat(r.views.shape[k]==="String" && r.views.fields[k],"No exact public text value");
  terms.push(r.views.fields[k]);
  let value;
  if (state.terminal) {
    const literal=optional?plan.viewOptions.find(v=>match(v) && same(v.to,field.to)).literal:visible;
    requireThat(typeof literal==="string" && plan.strings.includes(literal),"Expected a literal in the selected outcome");
    terms.push(String(plan.strings.indexOf(literal)));
    value={literal};
  } else {
    const copies=plan.viewCopies.filter(v=>match(v) && same(v.to,optional?[...field.to,"value"]:field.to));
    const [copy]=copies;
    requireThat(copies.length===1 && typeAt(layout,slot,copy.from)==="String","Expected one saved text field");
    const stored=["saved",...copy.from].join("."), term=r.updates[stored];
    requireThat(term && state.shape[stored]==="String","Missing saved field before local delivery");
    terms.push(term);
    meta.stored=stored;
    meta.copyLine=copy.line;
    value=suggestValues(plan,h)(term,"String");
    requireThat(value,"Unresolved saved text");
    // The call has one argument. Its wrapper name is absent on the wire.
    // Name equal leaves only if the request and saved field share a term.
    const [call]=r.sends, operation=call.operation, shared=[];
    for (const [key,x] of Object.entries(call.fields)) if (call.shape[key]==="String" && x===term) {
      const [sent,argument,...path]=key.split(".");
      requireThat(sent==="sent" && argument && typeAt(layout,layout.operations[operation].payload,path)==="String",
        "Unrecognized local subject path");
      shared.push(key);
      terms.push(x);
    }
    meta.call={operation,shared};
  }
  return {meta,bits,variant,option,presence,terms,value};
}

// Visible fields are checked individually. Every case for that field
// must be nonempty, and the complete decision must be accounted for.
export function taskReadRule(plan,p,projection,job,proposed) {
  const {state,event,line,field}=job, {machine:m}=p, operation=event.split("::")[0];
  const handlers=plan.handlers.filter(h=>h.from===state && h.event===event), [h]=handlers;
  requireThat(plan.digest && plan.digest===p.info.digest && !plan.gaps.length && m.local?.role==="task" &&
    !m.keyedReplies?.size && m.inputs.replies.has(event) && handlers.length===1 &&
    h.line===line && m.source.states[state]?.on[event]===line && remoteCaller(p,operation,handlers) &&
    !h.ambient.bind && !h.ambient.cancel && h.domain && h.valid && h.routes.length && h.routes.length<=8 &&
    h.routes.every(r=>r.when) && same(plan.viewCopies,projection.viewCopies),"Invalid remote task reply or changed view");
  const fifo=replyBoundary(plan,p,state,handlers), reader=formulaReader(plan,h);
  const cases=h.routes.map(r=>source(plan,p,projection,h,r,field));
  const choices=proposed??cases.map(({meta,variant,option,value},i)=>({...meta,
    ...(variant && {variant}),...(option && {option}),...(value && {value}),
    ...(cases.length>1 && {condition:{rule:reader.path(h.routes[i].when)}})}));
  requireThat(choices.length===cases.length,"Missing task outcome");
  const guards=choices.map(c=>c.condition?conditionTerm(h,c.condition,plan.strings):"true");
  const faults=[not(once(guards)),not(once(h.routes.map(r=>r.when)))];
  let body="; "+state+" on "+event+" L"+line+" · "+name(field)+"\n; "+
    Object.entries(h.vars).map(([k,x])=>k+"="+x).join(" ")+"\n(assert "+and([h.domain,h.valid])+")\n";
  for (const [i,c] of choices.entries()) {
    const {variant,option,value,condition,...metadata}=c, {meta,bits,presence,terms}=cases[i];
    requireThat(same(metadata,meta) && (bits.length?bits.some(b=>b.tag===variant):variant===undefined) &&
      option===cases[i].option && !!value===!!terms.length,"Different stored or public field");
    const errors=[not(h.routes[i].when),...bits.map(b=>wrong(b.term,b.tag===variant))];
    if (option) errors.push(wrong(presence,option==="Some"));
    if (value) {
      const expected=valueTerm(value,"String",h,plan.strings);
      for (const term of terms) errors.push(wrong(term,expected));
    }
    faults.push(and([guards[i],or(errors)]));
    body+="; "+JSON.stringify(c)+"\n"+query(guards[i]);
  }
  const script=plan.smt+body+"; Missing or wrong task exit, constructor, saved field, call or public value?\n"+query(or(faults));
  const expected=[...choices.map(()=>"sat"),"unsat"];
  requireThat(solve(script,{bytes:4<<20})===expected.join("\n"),"Incomplete or conflicting task read");
  return {claim:{state,event,line,field,cells:choices,...(fifo && {fifo})},script,expected};
}

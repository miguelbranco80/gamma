// The checked view reads one saved String. Its writer can copy a reply
// or immutable argument, or select a literal. The final query checks the
// saved value on each exit, including exits that share a destination.
import { formulaReader } from "./decision-formula.mjs";
import { observed } from "./invariant-samples.mjs";
import { requireThat,same,wireKey } from "./load.mjs";
import { substitute } from "./source-inputs.mjs";

const slot=r=>["saved",...r.from].join(".");
const terminalString=(plan,r)=>plan.states.some(s=>s.tag===r.state && s.terminal && s.shape[slot(r)]==="String");

function origin(h,read) {
  const stored=slot(read);
  const paths=h.routes.filter(r=>r.to===read.state);
  if (!paths.length) return;
  const keys=Object.keys(h.vars).filter(k=>h.shape[k]==="String" && !k.includes("#") &&
    (k==="input" || k.startsWith("input.") || k.startsWith("start.")) &&
    paths.every(r=>r.entered && r.updates[stored]===h.vars[k]));
  if (keys.length===1) return keys[0];
}

export function copiedReply(plan,hs,read) {
  return read.variant===null && terminalString(plan,read) && hs.some(h=>origin(h,read));
}

export function replyValues(plan,h,read) {
  const source=origin(h,read),stored=slot(read);
  requireThat(terminalString(plan,read),"Not a terminal string in "+read.state);
  if (source) return [{text:{source,stored,prefix:read.prefix??"",suffix:read.suffix??""}}];

  // The terminal String shape is essential. Numeric terms can be text
  // ordinals only here. Never substitute an example for a computed word.
  const paths=h.routes.filter(r=>r.to===read.state),term=paths[0]?.updates[stored];
  requireThat(term && read.variant===null && paths.every(r=>r.entered && r.updates[stored]===term),
    "No single origin for "+read.state+"."+stored);
  function literal(i) {
    requireThat(Number.isSafeInteger(i) && typeof plan.strings[i]==="string","Nonliteral terminal result");
    return {returned:stored,value:plan.strings[i]};
  }
  const result=formulaReader(plan,h).term(term);
  if (Number.isSafeInteger(result)) return [literal(result)];
  // A conditional expression inside a single return has one route. A
  // larger split would also need the enclosing branch tests in each cell.
  requireThat(h.routes.length===1 && result?.[0]==="ite" && result.length===4,"Unsupported terminal choice");
  const [,test,yes,no]=result;
  return [{condition:{rule:[test]},...literal(yes)},{condition:{rule:[["not",test]]},...literal(no)}];
}

export function savedTerm(plan,h,r,c) {
  const actual=r.updates[c.returned ?? c.text.stored];
  const wanted=c.returned ? plan.strings.indexOf(c.value) : h.vars[c.text.source];
  requireThat(r.entered && actual && wanted!==undefined && wanted!==-1,"Missing terminal assignment");
  return "(= "+actual+" "+wanted+")";
}

// Validate the source path itself instead of rejecting a whole handler
// for an unrelated refinement, e.g. a numeric argument beside the ticket.
function plainSource(layout,event,key) {
  const [role,...path]=key.split("."), [operation,tag]=event.split("::");
  let type=role==="start" ? ["record",layout.context] : layout.operations[operation].replies[tag];
  for (const part of path) {
    while (typeof type==="string" && Object.hasOwn(layout.types,type)) type=layout.types[type];
    requireThat(type?.[0]==="record" && Object.hasOwn(type[1],wireKey(part)),"Missing plain text path "+key);
    type=type[1][wireKey(part)];
  }
  while (typeof type==="string" && Object.hasOwn(layout.types,type)) type=layout.types[type];
  requireThat(type==="String","Refined or unsupported text source "+key);
}

// Exclude other potentially failing expressions in the view, even in
// sibling fields. The caller checks each handler site with the solver.
// Reading the view is conditional, e.g. concatenation can be too long.
export function checkTextSites(plan,hs,entries,field,layout) {
  const cells=entries.flatMap(e=>e.cells);
  if (!cells.some(c=>c.text || c.returned)) return;
  for (const e of entries) for (const c of e.cells) if (c.text) plainSource(layout,e.event,c.text.source);
  requireThat((plan.snapshots===null || plan.snapshots?.gaps?.length===0) && hs.every(h=>
    h.sites.every(s=>s.when && s.safe && !s.text && s.kind!=="value")),
    "Additional checks on the reply or view");
  for (const {state,text,line} of cells) {
    const sites=plan.snapshots?.handlers.filter(s=>s.from===state && s.event==="view "+field.view)
      .flatMap(s=>s.sites) ?? [];
    const [s]=sites;
    const joined=text && plan.viewText.some(r=>r.state===state &&
      r.view===field.view && same(r.to,field.to) && r.line===line);
    requireThat(joined ? sites.length===1 && s.kind==="expression" && s.line===line &&
      s.label===["view "+field.view,state,...field.to].join(".") &&
      s.when==="true" && s.safe && s.text?.copies===1 && s.text.joins>0 &&
      s.text.fixed===text.prefix.length+text.suffix.length : !sites.length,
      "Unsupported checks reading "+field.view+" in "+state);
  }
  return true;
}

export function agrees(cell,input,state,shown,start,context) {
  if (cell.returned) return shown===cell.value && observed({saved:state.value},cell.returned)===cell.value;
  if (!cell.text) return shown===cell.value;
  const {source,stored,prefix,suffix}=cell.text;
  const value=observed({input:input.event.payload,start},source);
  if (source.startsWith("start.") && observed({start:context},source)!==value) return false;
  return typeof value==="string" && observed({saved:state.value},stored)===value &&
    shown===prefix+value+suffix;
}

// A task launch replaces the solver's key with a scoped request id.
// Try that id for the same String throughout the proposed history,
// including other launch fields that might equal the key. This is only
// a candidate. Recheck every condition and guard on the actual inputs.
export function withKey(steps,key,actual) {
  const first=steps[0].fields;
  const name=Object.keys(first).find(k=>k.startsWith("start.") && wireKey(k.slice(6))===key);
  if (!name || typeof first[name]!=="string" || typeof actual!=="string" || first[name]===actual) return;
  return steps.map(s=>({...s,fields:Object.fromEntries(Object.entries(s.fields)
    .map(([k,v])=>[k,v===first[name] ? actual : v]))}));
}

// Vary either the reply or a single immutable launch argument. For the
// latter, keep the same subsequent inputs and delivery identities.
export function launchPair(first,second,source) {
  const [start,...rest]=first.trace;
  const value=observed({start:second.trace[0].init},source);
  const init=substitute(start.init,{[source]:value},["start"]);
  return value!==observed({start:start.init},source) && same(second.trace,[{...start,init},...rest]);
}

export function* alternatives(inputs,text,key) {
  for (const input of inputs) {
    const checks=[];
    yield {input,checks};
    if (!text) continue;
    const {init,event}=input, {source}=text;
    const original=observed({start:init,input:event?.payload},source);
    const values=init && key && wireKey(source.slice(6))===key ? [JSON.stringify(["scope","request-2"])] :
      ["","pass / β","B"];
    for (const next of values) if (next!==original) {
      if (init) {
        yield {input:{...input,init:substitute(init,{[source]:next},["start"])},checks};
        continue;
      }
      const payload=substitute(event.payload,{[source]:next},["input"]);
      yield {input:{...input,event:{...event,payload}},checks};
    }
  }
}

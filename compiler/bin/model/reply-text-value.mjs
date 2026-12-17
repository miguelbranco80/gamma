// The SMT model treats Strings as atoms. It proves the branch split.
// For the displayed text, compose an exact exit assignment with the
// lexical read in the checked view. No example stands in for that read.
import { observed } from "./invariant-samples.mjs";
import { requireThat,same } from "./load.mjs";
import { substitute } from "./source-inputs.mjs";

const slot=r=>["saved",...r.from].join(".");
const terminalString=(plan,r)=>plan.states.some(s=>s.tag===r.state && s.terminal && s.shape[slot(r)]==="String");

function origin(h,read) {
  const stored=slot(read);
  const paths=h.routes.filter(r=>r.to===read.state);
  if (!paths.length) return;
  const keys=Object.keys(h.vars).filter(k=>h.shape[k]==="String" && !k.includes("#") &&
    (k==="input" || k.startsWith("input.")) &&
    paths.every(r=>r.entered && r.updates[stored]===h.vars[k]));
  if (keys.length===1) return keys[0];
}

export function copiedReply(plan,hs,read) {
  return read.variant===null && terminalString(plan,read) && hs.some(h=>origin(h,read));
}

export function replyText(plan,h,read) {
  const source=origin(h,read),stored=slot(read);
  requireThat(terminalString(plan,read) && source,
    "No single reply field copied into "+read.state+"."+stored);
  return {source,stored,prefix:read.prefix??"",suffix:read.suffix??""};
}

// Exclude other potentially failing expressions in the view, even in
// sibling fields. The caller checks each handler site with the solver.
// Reading the view is conditional, e.g. concatenation can be too long.
export function checkTextSites(plan,hs,entries,field) {
  const cells=entries.flatMap(e=>e.cells);
  if (!cells.some(c=>c.text)) return;
  requireThat(!plan.snapshots?.gaps.length && hs.every(h=>h.valid==="true" &&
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

export function agrees(cell,input,state,shown) {
  if (!cell.text) return shown===cell.value;
  const {source,stored,prefix,suffix}=cell.text;
  const value=observed({input:input.event.payload},source);
  return typeof value==="string" && observed({saved:state.value},stored)===value &&
    shown===prefix+value+suffix;
}

// Keep the prefix, delivery identity and every other reply field fixed.
// The caller still runs the protocol validator, branch check and guards.
export function* alternatives(inputs,text) {
  for (const input of inputs) {
    const checks=[];
    yield {input,checks};
    if (!text) continue;
    const {event}=input;
    const original=observed({input:event.payload},text.source);
    for (const next of ["","pass / β","B"]) if (next!==original) {
      const payload=substitute(event.payload,{[text.source]:next},["input"]);
      yield {input:{...input,event:{...event,payload}},checks};
    }
  }
}

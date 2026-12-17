// An exact named sum has one constructor and all of its active payload.
// Check the public path against the automatic control projection or the
// checked view copy. A search hint in the observation plan cannot replace
// the assignment to the saved sum, or a missing payload field.
import {formulaReader} from "./decision-formula.mjs";
import {suggestValues,valueTerm} from "./event-values.mjs";
import {and,or} from "./induction-logic.mjs";
import {requireThat,same,wireKey} from "./load.mjs";
import {conditionTerm} from "./reply-conditions.mjs";
import {replyBoundary} from "./reply-fifo.mjs";
import {solve} from "./source-prefix.mjs";

const path=f=>[f.view,...f.to].join(".");
const no=x=>"(not "+x+")";
const wrong=(x,y)=>"(distinct "+x+" "+y+")";
const once=xs=>xs.length===1?xs[0]:"(= 1 (+ "+xs.map(x=>"(ite "+x+" 1 0)").join(" ")+"))";
const query=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";
const below=(k,root)=>k===root || k.startsWith(root+".");
const viewSort=t=>t==="String" || t==="Bool" ? t : "Int";

// Independently enumerate the selected wire payload. Two truncated
// projections can agree on every leaf they both happened to retain.
function payload(layout,ty) {
  const leaves=new Map();
  let left=256;
  function visit(t,k) {
    requireThat(--left>=0,"Variant payload too large");
    if (typeof t==="string" && Object.hasOwn(layout.types,t)) return visit(layout.types[t],k);
    if (t?.[0]==="refined") return visit(t[1],k);
    if (t?.[0]==="record") {
      const entries=Object.entries(t[1]);
      requireThat(entries.length,"Empty record in variant payload");
      for (const [name,v] of entries) visit(v,k+"."+name);
      return;
    }
    requireThat(["String","Int","Nat","Bool","Duration","Instant"].includes(t) && !leaves.has(k),
      "Unsupported or ambiguous variant payload");
    leaves.set(k,t);
  }
  if (ty!==null) visit(ty,"");
  return leaves;
}

function source(plan,p,projection,r,field) {
  const name=path(field), state=plan.states.find(s=>s.tag===r.to);
  const [kind,arms]=p.layout.types[field.type], names=Object.keys(arms);
  requireThat(kind==="variants" && names.length && state && r.entered &&
    state.terminal===p.machine.terminalTags.has(r.to) && r.views,"Unsupported variant destination");
  const reads=plan.viewCopies.filter(v=>v.state===r.to && v.view===field.view && v.variant===null &&
    (same(v.to,field.to) || same(v.to,[...field.to,"value"])));
  const [copy]=reads, whole=copy && same(copy.to,field.to);
  const stored=copy && ["saved",...copy.from].join(".");
  const fixed=projection.views[name+".tag"]?.[r.to];
  requireThat(reads.length<=1 && (whole ? fixed===undefined : typeof fixed==="string" && Object.hasOwn(arms,fixed) &&
    !!copy===(arms[fixed]!==null)),"Expected a direct constructor or a whole saved variant in "+r.to);

  const bits=names.map(tag=>{
    const suffix=".#is_"+tag, k=name+suffix;
    const terms=[r.views.fields[k]];
    if (whole) {
      requireThat(state.slots[stored+suffix]==="Bool","Missing saved constructor "+tag);
      terms.push(r.updates[stored+suffix]);
    } else terms.push(String(fixed===tag));
    requireThat(r.views.shape[k]==="Bool" && terms.every(Boolean),"Missing constructor "+tag);
    return {tag,terms};
  });
  const chosen=bits.filter(b=>b.terms[0]==="true");
  requireThat(chosen.length===1,"No fixed public constructor on this exit");
  const tag=chosen[0].tag, suffix=".#as_"+tag;
  const root=name+suffix, from=whole?stored+suffix:stored;
  const expected=payload(p.layout,arms[tag]), leaves=[];
  for (const [k,x] of Object.entries(r.views.fields)) {
    if (!below(k,root)) continue;
    const tail=k.slice(root.length), wire=tail.split(".").map(wireKey).join(".");
    const type=expected.get(wire), key=from+tail;
    requireThat(copy && type && viewSort(type)===r.views.shape[k] && x && r.updates[key] &&
      (whole?state.slots:state.shape)[key]===type,"Unresolved or mistyped variant payload "+k);
    expected.delete(wire);
    leaves.push({tail,type,terms:[x,r.updates[key]]});
  }
  requireThat(!expected.size,"Incomplete variant payload for "+tag);
  return {bits,tag,leaves,meta:{terminal:state.terminal,...(copy && {stored,whole,viewLine:copy.line})}};
}

function proposal(plan,h,exits) {
  const read=suggestValues(plan,h), reader=formulaReader(plan,h);
  return exits.map(({tag,leaves},i)=>{
    const values=leaves.map(({tail,type,terms})=>{
      const value=read(terms[0],type);
      requireThat(value,"No readable equation for "+tag+tail);
      return {tail,type,value};
    });
    const condition=exits.length>1 && {rule:reader.path(h.routes[i].when)};
    return {tag,values,...(condition && {condition})};
  });
}

// Shorten a list of equations to 'field = saved' only for the complete
// prior record. The SMT query still checks every individual leaf.
function carriedRecord(p,h,values) {
  const v=values.find(v=>v.value.key?.startsWith("saved."));
  if (!v) return;
  const from=v.value.key.slice("saved".length);
  if (!v.tail.endsWith(from)) return;
  const root=v.tail.slice(0,-from.length);
  if (!root) return;
  let fields;
  try {fields=payload(p.layout,p.layout.states[p.machine.version][h.from]);}
  catch {return;}
  const copies=values.filter(v=>below(v.tail,root));
  if (fields.size && fields.size===copies.length && copies.every(({tail,type,value})=>{
    const suffix=tail.slice(root.length);
    return same(value,{key:"saved"+suffix}) && fields.get(suffix.split(".").map(wireKey).join("."))===type;
  })) return root;
}

// Rebuild each candidate's meaning. Check every route even when several
// enter the same state. Require a nonempty domain per case, a partition
// and no disagreements in any tag bit or selected scalar, all from source.
export function variantRule(plan,p,projection,job,proposed) {
  const {state,event,line,field}=job, m=p.machine;
  const handlers=plan.handlers.filter(h=>h.from===state && h.event===event), [h]=handlers;
  requireThat(plan.digest && plan.digest===p.info.digest && !plan.gaps.length &&
    !m.local && !m.keyedReplies?.size && m.inputs.replies.has(event) &&
    handlers.length===1 && m.source.states[state]?.on[event]===line && h.line===line &&
    h.domain && h.valid && h.routes.length && h.routes.length<=8 && h.routes.every(r=>r.when) &&
    same(plan.viewCopies,projection.viewCopies),"Unsupported or incomplete remote reply");
  const fifo=replyBoundary(plan,p,state,[h]);
  const exits=h.routes.map(r=>source(plan,p,projection,r,field));
  const offers=proposed??proposal(plan,h,exits);
  requireThat(offers.length===exits.length,"Missing variant case");
  const terms=offers.map(c=>c.condition?conditionTerm(h,c.condition,plan.strings):"true");
  const conflicts=[no(once(terms)),no(once(h.routes.map(r=>r.when)))];
  let body="; "+state+" on "+event+" L"+line+" · "+path(field)+"\n; "+
    Object.entries(h.vars).map(([k,v])=>k+"="+v).join(" ")+"\n(assert "+and([h.domain,h.valid])+")\n";
  const cells=offers.map(({tag,condition,values},i)=>{
    const {bits,leaves,meta}=exits[i], r=h.routes[i];
    const errors=[no(r.when)];
    for (const b of bits) for (const x of b.terms) errors.push(wrong(x,b.tag===tag));
    requireThat(values.length===leaves.length,"Incomplete selected payload");
    for (const [j,{tail,type,terms}] of leaves.entries()) {
      const v=values[j];
      requireThat(v.tail===tail && v.type===type,"Different variant field or type");
      const expected=valueTerm(v.value,type,h,plan.strings);
      for (const x of terms) errors.push(wrong(x,expected));
    }
    conflicts.push(and([terms[i],or(errors)]));
    const cell={to:r.to,line:r.line,...meta,tag,values,...(condition && {condition})};
    const savedRecord=carriedRecord(p,h,values);
    if (savedRecord) cell.savedRecord=savedRecord;
    body+="; "+JSON.stringify(cell)+"\n"+query(terms[i]);
    return cell;
  });
  const script=plan.smt+body+"; Uncovered, overlapping, wrong exit, constructor or payload?\n"+query(or(conflicts));
  const expected=[...cells.map(()=>"sat"),"unsat"];
  requireThat(solve(script,{bytes:4<<20})===expected.join("\n"),"Incomplete or conflicting public variant");
  return {claim:{state,event,line,field,cells,...(fifo && {fifo})},script,expected};
}

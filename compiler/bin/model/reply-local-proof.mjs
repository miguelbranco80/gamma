// A local answer is not a remote reply. The Writer resumes its caller
// inside a joint commit. This checks the caller's part conditional on a
// matching, accepted delivery. The Writer's honesty is not an axiom.
import {formulaReader} from "./decision-formula.mjs";
import {suggestValues,valueTerm} from "./event-values.mjs";
import {and,or} from "./induction-logic.mjs";
import {requireThat,same,wireKey} from "./load.mjs";
import {conditionTerm} from "./reply-conditions.mjs";
import {once,payload,query,typeAt,wrong} from "./reply-result.mjs";
import {solve} from "./source-prefix.mjs";

const no=x=>"(not "+x+")";
const keys=x=>Object.keys(x).sort();
const path=f=>[f.view,...f.to].join(".");
const yes=(x,msg)=>{requireThat(x,msg);return x;};

// Strip padding in a conditional value only as a proposal. The final
// query checks the original term under the whole proposed condition.
function select(value,rule) {
  if (!value?.flag) return value;
  const test=["field",value.flag,"boolean"];
  if (rule.some(x=>same(x,test))) return select(value.yes,rule);
  if (rule.some(x=>same(x,["not",test]))) return select(value.no,rule);
  return value;
}

function stored(p,state,r,tag,type) {
  const root="saved.#as_"+tag, expected=payload(p.layout,type), leaves=[];
  for (const [key,term] of Object.entries(r.updates)) {
    if (key!==root && !key.startsWith(root+".")) continue;
    const tail=key.slice(root.length), wire=tail.split(".").map(wireKey).join(".");
    const scalar=expected.get(wire);
    requireThat(term && scalar && state.slots[key]===scalar,"Missing or mistyped result field "+key);
    leaves.push({tail,type:scalar,term});
    expected.delete(wire);
  }
  requireThat(!expected.size,"Incomplete payload for "+tag);
  return leaves;
}

function branch(plan,p,h,r,route) {
  const m=p.machine, state=plan.states.find(s=>s.tag===r.to);
  requireThat(state?.terminal && m.terminalTags.has(r.to) && r.entered && r.when && r.views &&
    !r.sends.length && !r.localReplies.length,"Expected a direct terminal return on local delivery");
  const sum=typeAt(p.layout,p.layout.states[m.version][r.to],[]);
  requireThat(sum?.[0]==="variants","Expected a named task result");
  const arms=sum[1], tags=keys(arms);
  requireThat(tags.length && tags.length<=16,"Oversized or empty result");
  const bits=tags.map(tag=>{
    const k="saved.#is_"+tag;
    requireThat(state.slots[k]==="Bool" && r.updates[k],"Missing constructor bit "+tag);
    return {tag,term:r.updates[k]};
  });
  // Keep every non-literal selector, including ones we cannot reach in
  // the example search. A missing example will keep this group open.
  const reader=formulaReader(plan,h);
  return bits.filter(b=>b.term!=="false").map(({tag,term})=>{
    const rule=[...(r.when==="true"?[]:reader.path(r.when)),...(term==="true"?[]:reader.path(term))];
    const leaves=stored(p,state,r,tag,arms[tag]);
    return {r,route,bits,tags,tag,rule,leaves};
  });
}

// Check the exact match arm, option presence and the active payload.
// Read a copied field through the selected constructor, never through
// an inactive padded slot belonging to another constructor.
function displayed(plan,p,projection,{r,tags,tag,leaves},field,values,errors) {
  const optional=field.type==="Option", name=path(field);
  const root=plan.replySchema.views.find(([v])=>v===field.view)?.[1];
  const type=typeAt(p.layout,root,field.to);
  requireThat(optional?type?.[0]==="Option" && typeAt(p.layout,type[1],[])==="String":
    field.type==="String" && type==="String","Unsupported public task result");
  const data=projection.views[name+(optional?".tag":"")]?.[r.to];
  requireThat(data && same(keys(data),tags),"Missing or changed result match for "+name);
  const matches=v=>v.state===r.to && v.variant===tag && v.view===field.view;
  const checked=(key,t)=>{
    requireThat(r.views.shape[key]===t && r.views.fields[key],"Missing projected "+key);
    return r.views.fields[key];
  };
  let literal=data[tag], option;
  if (optional) {
    const opts=plan.viewOptions.filter(v=>matches(v) && same(v.to,field.to));
    option=literal;
    requireThat(opts.length===1 && ["Some","None"].includes(option) && opts[0].tag===option,
      "Different option constructor for "+name);
    errors.push(wrong(checked(name+".#isSome","Bool"),option==="Some"));
    if (option==="None") return {field,option};
    literal=opts[0].literal;
  }
  const shown=checked(name+(optional?".#Some":""),"String");
  const copies=plan.viewCopies.filter(v=>matches(v) && same(v.to,optional?[...field.to,"value"]:field.to));
  if (typeof literal==="string") {
    requireThat(!copies.length && plan.strings.includes(literal),"Unknown or ambiguous returned text");
    errors.push(wrong(shown,plan.strings.indexOf(literal)));
    return {field,...(optional && {option}),value:{literal}};
  }
  requireThat(optional && copies.length===1,"Expected one active copy into "+name);
  const tail=copies[0].from.map(x=>"."+x).join("");
  const i=leaves.findIndex(x=>x.tail===tail && x.type==="String");
  requireThat(i>=0,"Missing active result value for "+name);
  errors.push(wrong(shown,leaves[i].term));
  return {field,option,value:values[i].value,from:tail,line:copies[0].line};
}

export function localReadRule(plan,p,projection,job,proposed) {
  const {state,event,line,fields}=job,{machine:m}=p, local=m.local;
  const handlers=plan.handlers.filter(h=>h.from===state && h.event===event),[h]=handlers;
  requireThat(plan.digest && plan.digest===p.info.digest && !plan.gaps.length && plan.replySchema.task &&
    local?.role==="task" && m.source.task && !m.keyedReplies?.size && local.reply===event &&
    !m.inputs.replies.has(event) && p.layout.operations[local.operation]?.mode==="local" &&
    Object.values(m.source.states).every(s=>!s.defer.length) && handlers.length===1 &&
    m.source.states[state]?.on[event]===line && h.line===line && h.domain && h.valid &&
    !h.ambient.bind && !h.ambient.cancel && h.routes.length && h.routes.length<=8 &&
    fields.length && fields.length<=16 && new Set(fields.map(path)).size===fields.length &&
    same(plan.viewCopies,projection.viewCopies),"Incomplete local reply or changed caller projection");
  const paths=h.routes.flatMap((r,i)=>branch(plan,p,h,r,i));
  requireThat(paths.length && paths.length<=24,"Empty or oversized local result split");
  const suggest=suggestValues(plan,h);
  const choices=proposed??paths.map(({route,tag,rule,leaves})=>({
    route,tag,...(rule.length && {condition:{rule}}),
    values:leaves.map(({tail,type,term})=>({tail,type,
      value:yes(select(suggest(term,type),rule),"Unknown payload equation for "+tag+tail)}))
  }));
  requireThat(choices.length===paths.length,"Missing local result case");
  const guards=choices.map(c=>c.condition?conditionTerm(h,c.condition,plan.strings):"true");
  const conflicts=[no(once(guards)),no(once(h.routes.map(r=>r.when)))];
  let body="; Caller "+state+" on "+event+" L"+line+"\n; "+
    Object.entries(h.vars).map(([k,x])=>k+"="+x).join(" ")+"\n; Text "+JSON.stringify(plan.strings)+
    "\n(assert "+and([h.domain,h.valid])+")\n";
  const cells=choices.map(({route,tag,values,condition},i)=>{
    const b=paths[i], {r,leaves,bits}=b;
    requireThat(route===b.route && tag===b.tag && values.length===leaves.length,"Changed local result or payload");
    const errors=[no(r.when),...bits.map(bit=>wrong(bit.term,bit.tag===tag))];
    for (const [j,{term,tail,type}] of leaves.entries()) {
      const v=values[j];
      requireThat(v.tail===tail && v.type===type,"Wrong active payload field");
      errors.push(wrong(term,valueTerm(v.value,type,h,plan.strings)));
    }
    const outputs=fields.map(f=>displayed(plan,p,projection,b,f,values,errors));
    const cell={route,to:r.to,line:r.line,tag,...(condition && {condition}),values,outputs};
    body+="; "+JSON.stringify(cell)+"\n"+query(guards[i]);
    conflicts.push(and([guards[i],or(errors)]));
    return cell;
  });
  const script=plan.smt+body+"; Missing case, conflicting constructor, payload or public read?\n"+query(or(conflicts));
  const expected=[...cells.map(()=>"sat"),"unsat"];
  requireThat(solve(script,{bytes:4<<20})===expected.join("\n"),"Incomplete or conflicting local result");
  return {claim:{state,event,line,fields,cells},script,expected};
}

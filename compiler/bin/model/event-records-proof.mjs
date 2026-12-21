// A payload can flatten fields from two or more saved records of the
// same declared type. Derive the columns without using similar names.
// Individual membership is strictly weaker than a common witness.
import { isolated } from "../core/solver.mjs";
import {layoutCheck} from "./event-options.mjs";
import {and,or} from "./induction-logic.mjs";
import {requireThat,same,wireKey} from "./load.mjs";
import {solve} from "./source-prefix.mjs";

const no=x=>"(not "+x+")";
const ask=(label,x)=>"; "+label+"\n" + isolated(x);
const answers=(script,bounds)=>{
  const out=solve(script,bounds).split("\n");
  requireThat(out.every(x=>x==="sat" || x==="unsat"),"Inconclusive record comparison");
  return out;
};

// Only named sibling records. A matching number of projected scalars
// is insufficient. Check the entire input and output wire layouts.
export function* recordGroups(p,h,s,bounds) {
  const {layout,machine}=p, state=layout.states[machine.version][h.from];
  const shape=typeof state==="string"?layout.types[state]:state;
  if (shape?.[0]!=="record" || Object.keys(s.slots).length || Object.keys(s.shape).length>bounds.arguments) return;
  const members=[];
  for (const [name,t] of Object.entries(shape[1])) {
    const optional=t?.[0]==="Option", record=optional?t[1]:t;
    if (typeof record==="string" && layout.types[record]?.[0]==="record") members.push({record,name,optional});
  }
  for (const [record,rows] of Map.groupBy(members,m=>m.record)) {
    if (rows.length<2 || rows.length>bounds.slots) continue;
    layoutCheck(layout,h,{saved:state,input:layout.events[h.event],start:["record",layout.context],now:"Instant"},true);
    layoutCheck(layout,s,{sent:layout.operations[s.operation].payload},true);
    const schema={...h.shape,...h.slots};
    const roots=new Set(Object.keys(schema).filter(k=>k.startsWith("saved.")).map(k=>k.split(".")[1]));
    const slots=rows.map(({name,optional})=>{
      const names=[...roots].filter(k=>wireKey(k)===name);
      requireThat(names.length===1,"Ambiguous saved record");
      const field="saved."+names[0], prefix=field+(optional?".#Some.":".");
      const active=optional?h.vars[field+".#isSome"]:"true";
      requireThat(!optional || h.slots[field+".#isSome"]==="Bool" && /^x\d+$/.test(active),"Missing record marker");
      const leaves=Object.keys(schema).filter(k=>k.startsWith(prefix)).sort();
      requireThat(leaves.every(k=>/^x\d+$/.test(h.vars[k])),"Missing record source term");
      return {field,optional,active,values:leaves.map(k=>h.vars[k]),
        fields:leaves.map(k=>({source:k.slice(prefix.length),type:schema[k]}))};
    });
    const fields=slots[0].fields;
    if (fields.length<2 || fields.length>bounds.width || fields.some(f=>f.source.includes("#"))) continue;
    requireThat(slots.every(x=>same(x.fields,fields)),"Incomplete saved record");
    yield {record,slots,fields};
  }
}

// For each member, ask which request arguments always equal that
// member of at least one present record. An alternative can coincide
// on the samples and still have a counterexample on the full exit.
export function recordProof(plan,h,r,group,bounds) {
  const [s]=r.sends, {record,slots,fields}=group;
  requireThat(r.sends.length===1 && s.when==="true" &&
    Object.keys(s.shape).every(k=>s.fields[k]),"Incomplete outgoing record");
  const head=plan.smt+"; "+h.from+" on "+h.event+" L"+h.line+" to "+s.operation+" L"+s.line+"\n; "+
    slots.map(x=>x.field).join(" or ")+"\n(assert "+and([h.domain,h.valid,r.when])+")\n";
  const matrix=[];
  const equal=(slot,i,k)=>"(= "+slot.values[i]+" "+s.fields[k]+")";
  for (const [i,{type,source}] of fields.entries()) {
    for (const [sent,t] of Object.entries(s.shape)) if (type===t) {
      const held=or(slots.map(x=>and([x.active,equal(x,i,sent)])));
      matrix.push({i,sent,query:ask(sent+" can differ from every present "+source+"?",no(held))});
    }
  }
  if (fields.some((_,i)=>!matrix.some(m=>m.i===i))) return;
  const prior=head+ask("Exit possible?","true")+matrix.map(m=>m.query).join("");
  const result=answers(prior,bounds);
  requireThat(result.length===matrix.length+1 && result[0]==="sat","Missing live exit");
  const matches=fields.map((_,i)=>matrix.filter((m,j)=>m.i===i && result[j+1]==="unsat"));
  if (matches.some(xs=>xs.length!==1)) return;
  const columns=fields.map((f,i)=>({...f,sent:matches[i][0].sent}));
  if (new Set(columns.map(c=>c.sent)).size!==fields.length) return;

  // Recheck every column in the same file as the tuple obligation.
  // A single present slot must match every selected argument at once.
  const whole=slots.map(x=>and([x.active,...columns.map((c,i)=>equal(x,i,c.sent))]));
  const mixed=no(or(whole));
  const alone=whole.map((x,i)=>and([x,...whole.filter((_,j)=>j!==i).map(no)]));
  const script=prior+ask("Can the tuple differ from every present "+record+"?",mixed)+
    alone.map((x,i)=>ask(slots[i].field+" alone matches?",x)).join("");
  const expected=answers(script,bounds);
  requireThat(expected.length===result.length+1+alone.length && same(expected.slice(0,result.length),result),
    "Changed column proofs");
  const proved=expected[result.length]==="unsat";
  const goals=proved ? alone.flatMap((x,i)=>expected[result.length+1+i]==="sat"?[{target:i,x}]:[]) :
    [{target:"mixed",x:mixed}];
  // An unconditional copy from one fixed record already has equations.
  if (proved && goals.length<2) return;
  const claim={record,columns,slots:slots.map(({field,optional})=>({field,optional}))};
  return {claim,script,expected,proved,goals:goals.map(({target,x})=>({h,goal:and([r.when,x]),target}))};
}

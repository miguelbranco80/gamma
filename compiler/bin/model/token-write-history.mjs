// In the ordinary copy of the graph the solver may
// select any issuing transition. In the other copy a frozen payload
// remembers that occurrence forever, even across a second write, a stay,
// a loop or a replay. A third tracks prefixes with no write yet.
// The frozen fields never enter generated decisions.
import { inductRelations } from "./induction.mjs";
import { and, numeric } from "./induction-logic.mjs";
import { methodOf, requireThat, same, wireKey } from "./load.mjs";

const entries = Object.entries;
const plain = name => !name.includes("#");
const types = ["Bool","String","Int","Nat","Instant","Duration"];
export const marked = tag => "after:"+tag;
export const before = tag => "before:"+tag;
export const prior = name => "earlier."+name.slice(5);
export const path = k => k.split(".").slice(1).map(wireKey);
export const value = (body,k) => path(k).reduce((obj,key)=>obj?.[key],body);
export const sort = type => type==="Bool" ? "Bool" : "Int";

// A whole-payload claim needs the entire generated wire schema, not
// just the subset for which the compiler could produce scalar terms.
function complete(layout,operation,shape) {
  const op=layout.operations[operation];
  if (op?.mode!=="write") return false;
  const leaves = new Map();
  let visits=0;
  function walk(type,p,depth) {
    if (++visits>256 || depth>16) return false;
    if (typeof type==="string" && Object.hasOwn(layout.types,type))
      return walk(layout.types[type],p,depth+1);
    if (type?.[0]==="refined") return walk(type[1],p,depth+1);
    if (type?.[0]==="record") return entries(type[1]).length>0 &&
      entries(type[1]).every(([key,t])=>walk(t,[...p,key],depth+1));
    if (!types.includes(type) || leaves.has(p.join("."))) return false;
    leaves.set(p.join("."),type);
    return true;
  }
  return walk(op.payload,[],0) && leaves.size===entries(shape).length &&
    entries(shape).every(([k,t])=>leaves.get(path(k).join("."))===t);
}

export function writeJobs(plan,p,bounds,gaps) {
  const { source } = p.machine;
  const dispatch = [[null,null,source.init],...entries(source.states).flatMap(([tag,state])=>
    entries(state.on).map(([event,line])=>[tag,event,line]))];
  const order = xs=>xs.map(x=>JSON.stringify(x)).sort();
  const states = new Map(plan.states.map(s=>[s.tag,s]));
  requireThat(plan.digest && plan.digest===p.info.digest && !plan.error && !plan.gaps.length &&
    states.size===plan.states.length && states.size<=bounds.states &&
    same(order(dispatch),order(plan.handlers.map(h=>[h.from,h.event,h.line]))),
    "Incomplete dispatch in the write projection");
  const all=[];
  for (const h of plan.handlers) {
    const expected={...plan.context,...states.get(h.from)?.shape};
    requireThat((h.from===null || states.has(h.from)) && h.domain && h.routes.length &&
      entries(expected).every(([k,t])=>!plain(k) || h.shape[k]===t && h.vars[k]),
      "Missing context or saved field in a handler");
    for (const [route,r] of h.routes.entries()) {
      requireThat(states.has(r.to) && r.when && (r.entered || r.to===h.from),"Incomplete write path");
      for (const [index,s] of r.sends.entries()) all.push({h,r,s,route,index});
    }
  }
  const jobs=[];
  for (const [operation,sites] of Map.groupBy(all,t=>methodOf(t.s.operation))) {
    const {shape,kind}=sites[0].s;
    const fields=Object.keys(shape), nested=fields.filter(k=>path(k).length>1);
    const scalars=fields.filter(k=>path(k).length===1);
    if (kind!=="write" || !nested.length || !scalars.length) continue;
    if (sites.length>bounds.sites || fields.length>bounds.fields || jobs.length>=bounds.operations) {
      gaps.add("write inventory budget"); continue;
    }
    if (sites.some(({s})=>s.kind!==kind || s.operation!==operation || !s.when || !same(s.shape,shape) ||
        fields.some(k=>!s.fields[k])) || !fields.every(k=>plain(k) && k.startsWith("sent.")) ||
        new Set(fields.map(k=>path(k).join("."))).size!==fields.length || !complete(p.layout,operation,shape)) {
      gaps.add(operation+" has incomplete payload projections or named lanes"); continue;
    }
    const inventory=sites.map(({h,r,s,route,index})=>({from:h.from,event:h.event,line:h.line,
      to:r.to,exit:r.line,entered:r.entered,route,index,write:s.line}));
    const records=[...new Set(nested.map(k=>path(k)[0]))];
    jobs.push({operation,sites,shape,fields,nested,scalars,inventory,records});
  }
  return jobs;
}

function candidates(left,right) {
  return entries(left).flatMap(([a,t])=>plain(a) ? entries(right).filter(([b,u])=>
    plain(b) && (t===u || numeric(t) && numeric(u))).map(([b])=>({a,op:"==",b})) : []);
}

export function writeHistory(plan,job,out,index,bounds) {
  const {operation,fields,shape}=job;
  let header="; Build "+plan.digest+"\n; after: states retain one earlier "+operation+" payload.\n"+
    "; before: states include all prefixes without a "+operation+" write.\n"+plan.smt;
  const frozen={}, types={};
  for (const [i,k] of fields.entries()) {
    const key=prior(k), name="frozen"+i;
    frozen[key]=name;
    types[key]=shape[k];
    header+="; "+name+" = "+key+"\n(declare-const "+name+" "+sort(shape[k])+")\n";
  }
  const states=new Map(), steps=[];
  for (const {tag,shape:saved} of plan.states) {
    const facts=candidates(saved,plan.context);
    states.set(tag,{tag,excluded:true,facts});
    states.set(before(tag),{tag:before(tag),excluded:true,facts:[]});
    states.set(marked(tag),{tag:marked(tag),excluded:true,
      facts:[...facts,...candidates(types,{...saved,...plan.context})]});
  }
  let size=0;
  function add(h,r,pre,post,guard) {
    requireThat(steps.length<bounds.paths,"Too many steps in the write history");
    steps.push({h,r,pre,post,guard,id:"s"+steps.length});
    size+=guard.length;
  }
  for (const h of plan.handlers) for (const r of h.routes) {
    const post={...r.updates};
    for (const k of Object.keys(plan.context)) post[k]=h.vars[k];
    const guard=and([h.domain,r.when]), dest={...r,to:marked(r.to)};
    add(h,r,h.vars,post,guard);
    const writes=r.sends.filter(s=>s.operation===operation);
    // Only a syntactically unconditional send cuts a no-write prefix.
    // The independent lowered coverage table confirms that distinction.
    if (!writes.some(s=>s.when==="true"))
      add(h.from===null ? h : {...h,from:before(h.from)}, {...r,to:before(r.to)},h.vars,post,guard);
    for (const s of writes) {
      const first={...post};
      for (const k of fields) first[prior(k)]=s.fields[k];
      add(h,dest,h.vars,first,and([guard,s.when]));
    }
    if (h.from!==null) add({...h,from:marked(h.from)},dest,{...h.vars,...frozen},{...post,...frozen},guard);
  }
  requireThat(size+2*header.length<=bounds.bytes &&
    [...states.values()].reduce((n,s)=>n+s.facts.length,0)<=bounds.facts,"Oversized write history");
  // The shared inference pass discards refuted hypotheses, then starts
  // over to certify the final conjunction on every edge, including init.
  const model={header,states,steps,operations:[],rules:[]};
  const history=inductRelations(model,out,"token-write-history-"+index+".smt2");
  return {header,states,frozen,history:{...history,states:[...states.values()]}};
}

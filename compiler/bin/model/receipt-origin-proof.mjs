// A receipt criterion identifies an interesting result. Use its name as
// a question only. Check every way of entering that terminal result, even
// from a timer, a caller or an unrelated reply with no inferred criterion.
import {inductRelations,relationCertificate} from "./induction.mjs";
import {and,invariant,or} from "./induction-logic.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {coordinates,count,limit,memory,receiptModel,wire} from "./receipt-origin-model.mjs";
import {query,wrong} from "./reply-result.mjs";
import {solve} from "./source-prefix.mjs";
import {named} from "./whole-record.mjs";

const eq=(a,b)=>"(= "+a+" "+b+")";
export const op=rule=>rule.event.split("::")[0];
const on=(h,r)=>h.from===r.state && h.event===r.event && h.line===r.line;

export function selected(plan,{to,field,literal},r) {
  if (r.to!==to) return "false";
  if (!field) return "true";
  const key=r.updates[field], ty=plan.states.find(s=>s.tag===to)?.shape[field];
  const value=ty==="String"?plan.strings.indexOf(literal):literal;
  requireThat(typeof key==="string" && (
    ty==="String" && value>=0 || ty==="Bool" && typeof value==="boolean" ||
    ["Nat","Int","Instant","Duration"].includes(ty) && Number.isSafeInteger(value)),
    "Unsupported terminal selector");
  return eq(key,value<0?"(- "+(-value)+")":String(value));
}

// Prefer a common record in the two schemas. Names or a relation to a
// saved field can suggest other useful questions. Never use them to
// conclude equality. The terminal decision below checks each one anew.
function questions(l,model,operation,h,{rule,summary}) {
  const ty=l.operations[op(rule)].replies[rule.event.split("::")[1]];
  const inputs=coordinates(l,ty,"input",h.shape);
  const write=named(l,l.operations[operation].payload,"sent");
  const read=named(l,ty,"input");
  const pairs=[];
  for (const {key,type} of inputs) {
    const indices=model.fields.flatMap((f,i)=>f.type===type?[i]:[]);
    const shared=new Set();
    for (const [name,path] of read) {
      const prefix=write.get(name);
      if (!prefix || !path || !wire(key).startsWith(path+".")) continue;
      for (const i of indices) if (wire(model.fields[i].key)===prefix+wire(key).slice(path.length)) shared.add(i);
    }
    const names=indices.filter(i=>key!=="input" && key.split(".").at(-1)===model.fields[i].key.split(".").at(-1));
    const peers=summary.terms.filter(t=>["=","distinct"].includes(t[0]) &&
      t.some(x=>x?.[0]==="field" && x[1]===key)).flatMap(t=>
      t.filter(x=>x?.[0]==="field" && /^(saved|start)(\.|$)/.test(x[1])).map(x=>x[1]));
    const linked=indices.filter(i=>model.states.get(h.from).facts.some(f=>
      f.compare?.a===memory(i) && peers.includes(f.compare.b)));
    const found=shared.size?[...shared]:names.length===1?names:linked;
    requireThat(typeof h.vars[key]==="string" && pairs.length+found.length<=limit.fields,"Receipt field limit");
    for (const i of found) pairs.push({input:key,sent:model.fields[i].key,type});
  }
  requireThat(pairs.length,"No comparable receipt fields");
  return pairs;
}

export function proveReceiptOrigin(plan,p,operation,targets) {
  const model=receiptModel(plan,p,operation);
  const {fields,states,header,sites}=model;
  const {selector}=targets[0];
  requireThat(plan.states.some(s=>s.tag===selector.to && s.terminal) && targets.length<=limit.handlers &&
    targets.every(t=>same(t.selector,selector)),"Different receipt outcomes");
  const {proof,stats}=inductRelations(model);
  const base=relationCertificate(model);
  requireThat(base.startsWith(header) && hash(base)===proof.digest,"Changed receipt induction");
  const paths=model.steps.filter(s=>s.r.to===selector.to);
  let script=header+"(push 1)\n"+base.slice(header.length)+"(pop 1)\n"+
    "; Result "+JSON.stringify(selector)+"\n";
  for (const step of paths) {
    const {h,r,pre,id,guard}=step;
    const test=and([guard,invariant(states.get(h.from),pre),selected(plan,selector,r)]);
    requireThat(r.entered,"Unexpected terminal stay");
    script+="; "+(h.from?h.from+" + "+h.event:"init")+" at L"+r.line+"\n"+
      "(define-fun "+id+" () Bool "+test+")\n";
  }
  const other=paths.filter(s=>!targets.some(t=>on(s.h,t.rule)));
  script+="; Can another decision enter this result?\n"+query(or(other.map(s=>s.id)));
  const routes=[];
  for (const t of targets) {
    const {state,event,line}=t.rule;
    const hits=paths.filter(s=>on(s.h,t.rule));
    const h=hits[0]?.h;
    requireThat(h && hits.every(x=>x.h===h),"Missing receipt entry");
    const pairs=questions(p.layout,model,operation,h,t);
    const violation=f=>or(hits.map(s=>and([s.id,f(s)])));
    script+="; "+state+" + "+event+" · possible? No prior write? Count before or after different from one?\n"+
      query(or(hits.map(s=>s.id)))+
      query(violation(s=>eq(s.pre[count],"0")))+
      query(violation(s=>or([wrong(s.pre[count],"1"),wrong(s.post[count],"1")])));
    for (const {input,sent} of pairs) {
      const index=fields.findIndex(f=>f.key===sent);
      script+="; Can "+input+" differ from "+sent+" at any earlier queue?\n"+
        query(violation(s=>wrong(h.vars[input],s.pre[memory(index)])));
    }
    routes.push({state,event,line,pairs});
  }
  const expected=solve(script,limit).split("\n");
  requireThat(expected.every(s=>s==="sat" || s==="unsat") && same(expected.slice(0,2),["sat","unsat"]),
    "No checked receipt induction");
  let i=3;
  for (const r of routes) {
    requireThat(expected[i++]==="sat","No possible receipt for "+r.event);
    r.prior=expected[i++]==="unsat";
    r.one=expected[i++]==="unsat";
    requireThat(!r.one || r.prior,"Inconsistent receipt count");
    for (const pair of r.pairs) pair.equal=expected[i++]==="unsat" && r.prior;
  }
  requireThat(i===expected.length,"Missing receipt checks");
  const claim={operation,selector,sites,routes,only:expected[2]==="unsat"};
  return {claim,stats,script,proof:{digest:hash(script),solver:proof.solver,expected}};
}

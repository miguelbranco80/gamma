// Compare three evaluations of the same handler. In the first both
// records are present. In each other copy one saved Option becomes None.
// "Eligible" is operational: that record alone would be taken unchanged.
// Neither the selection order nor the conditions for eligibility are inputs.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { records } from "./crossed-fields.mjs";
import { and, or } from "./induction-logic.mjs";
import { hash, requireThat, wireKey } from "./load.mjs";
import { rename, solve } from "./source-prefix.mjs";

const eq = (x,y) => "(= "+x+" "+y+")";
const not = x => "(not "+x+")";
const implies = (x,y) => "(=> "+x+" "+y+")";
const test = x => "(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";
const label = key => key.split(".").map(wireKey).join(".");
const ordered = type => ["Int","Nat","Instant","Duration"].includes(type);
export const marker = name => "saved."+name+".#isSome";

// Named records suggest trials. Reconstruct all the leaves independently
// from the generated wire schema before equating two *whole* records.
// The scalar plan can silently lack a coordinate at its depth or width cap.
function leaves(layout,type) {
  const found = new Map();
  let work = 128;
  function visit(t,path,depth) {
    requireThat(--work >= 0 && depth<=12,"Choice record schema too large");
    if (typeof t==="string") {
      if (Object.hasOwn(layout.types,t)) return visit(layout.types[t],path,depth+1);
      requireThat(ordered(t) || t==="String" || t==="Bool","Unsupported choice field "+path);
      found.set(path,t);
    } else if (t?.[0]==="refined") visit(t[1],path,depth+1);
    else {
      requireThat(t?.[0]==="record","Incomplete choice record at "+path);
      for (const [k,v] of Object.entries(t[1])) visit(v,path ? path+"."+k : k,depth+1);
    }
  }
  visit(type,"",0);
  requireThat(found.size>0,"Empty choice record");
  return found;
}

function project(schema,terms,shape,prefix) {
  const fields = new Map();
  for (const [key,type] of Object.entries(shape)) if (label(key).startsWith(prefix+".")) {
    const path = key.split(".").slice(prefix.split(".").length).join(".");
    const name = label(path);
    requireThat(!fields.has(name) && schema.get(name)===type && typeof terms[key]==="string",
      "Missing or ambiguous choice field "+name);
    fields.set(name,{path,type,term:terms[key]});
  }
  requireThat(fields.size===schema.size,"Incomplete choice record at "+prefix);
  return fields;
}

export function choices(plan,{layout,machine},bounds,gaps) {
  const jobs = [], states = layout.states[machine.version];
  for (const h of plan.handlers) {
    const st = states[h.from], shape = typeof st==="string" ? layout.types[st] : st;
    if (shape?.[0]!=="record") continue;
    const options = Object.entries(shape[1]).filter(([,t])=>t?.[0]==="Option" &&
      typeof t[1]==="string" && layout.types[t[1]]?.[0]==="record");
    for (const [type,pair] of Map.groupBy(options,([,t])=>t[1])) {
      if (pair.length!==2) continue;
      const operations = new Set(h.routes.flatMap(r=>r.sends.filter(s=>s.kind!=="local").map(s=>s.operation)));
      const outputs = [];
      for (const operation of operations) {
        const field = records(layout,operation).get(type);
        if (field) outputs.push({operation,field});
        else if (field===null) gaps.add("Ambiguous arguments of "+operation);
      }
      if (!operations.size && h.routes.some(r=>states[r.to]===type)) {
        for (const to of new Set(h.routes.map(r=>r.to))) if (states[to]===type) outputs.push({to});
      }
      for (const output of outputs) {
        if (jobs.length>=bounds.groups) { gaps.add("choice groups"); return jobs; }
        const slots = pair.map(([name])=>{
          const key = Object.keys(h.slots).find(k=>label(k)===marker(name));
          return key?.split(".")[1] ?? name;
        });
        jobs.push({h,row:{state:h.from,event:h.event,line:h.line,type,slots,...output,status:"open",examples:[]}});
      }
    }
  }
  return jobs;
}

// A successful solo decision already passed its executable guards. Check
// that the joint decision presents precisely the same inputs to those
// pure predicates. Do not substitute a selected *argument* for a whole
// request. Context is shared, and no Writer queue is in scope here.
function guardedRequests({layout},h,row) {
  const rules = layout.rules ?? [];
  if (!rules.length) return;
  const commands = rules.filter(r=>r.reply===undefined);
  const sends = h.routes.flatMap(r=>r.sends);
  requireThat(!h.event.includes("::") && !rules.some(r=>r.from) && commands.every(r=>
    ["read","write"].includes(layout.operations[r.operation]?.mode) &&
    (r.operation===row.operation || !sends.some(s=>s.operation===r.operation))),
    "Other executable guards may affect this decision");
  const checks = commands.filter(r=>r.operation===row.operation);
  if (!checks.length) return;
  const op = layout.operations[row.operation], schema = leaves(layout,op.payload);
  const sites = sends.filter(s=>s.operation===row.operation);
  requireThat(sites.length**2*(schema.size+2)<=1024,"Guarded choice budget exceeded");
  const bodies = new Map();
  for (const s of sites) {
    const fields = project(schema,s.fields,s.shape,"sent");
    const terms = [...schema.keys()].map(k=>fields.get(k).term);
    terms.push(s.timeout);
    if (Object.hasOwn(op.replies,"Expired")) terms.push(s.safeUntil);
    requireThat(op.mode===s.kind && terms.every(x=>typeof x==="string"),"Incomplete guarded command");
    bodies.set(s,terms);
  }
  return {bodies,names:checks.map(r=>r.name)};
}

function decision(plan,p,{h,row},bounds) {
  requireThat(!plan.gaps.length && h.routes.length<=bounds.routes && h.ambient && !h.ambient.bind &&
    !h.ambient.cancel && !p.machine.local && !p.machine.keyedReplies?.has(h.event) &&
    plan.handlers.filter(g=>g.from===h.from && g.event===h.event).length===1,
    "Unsupported or incomplete decision");
  const guards = guardedRequests(p,h,row);
  requireThat(h.sites.every(s=>s.safe && !s.text),"An evaluation is not fully projected");
  const schema = leaves(p.layout,row.type);
  const inputs = row.slots.map(name=>{
    requireThat(h.slots[marker(name)]==="Bool" && h.vars[marker(name)],"Missing choice tag");
    return project(schema,h.vars,h.slots,"saved."+wireKey(name)+".#Some");
  });
  const fields = [...inputs[0]].map(([name,{path,type,term}])=>({
    path,type,left:term,right:inputs[1].get(name).term,
  }));
  row.fields = fields.map(({path,type})=>({path,type}));
  requireThat(fields.length<=bounds.fields,"Too many choice fields");
  const routes = h.routes.map(r=>{
    if (!row.operation) return {when:r.when,issued:r.to===row.to,
      value:r.to===row.to && project(schema,r.updates,plan.states.find(s=>s.tag===r.to).shape,"saved")};
    const sends = r.sends.filter(s=>s.operation===row.operation);
    requireThat(sends.every(s=>s.when==="true"),"Conditional request site");
    const value = sends.length===1 && project(schema,sends[0].fields,sends[0].shape,"sent."+row.field);
    return {when:r.when,issued:sends.length>0,value,body:value && guards?.bodies.get(sends[0])};
  });
  const safe = and(h.sites.map(s=>implies(s.when,s.safe)));
  // An extra send of this operation, an absent send, an opaque result
  // or a failed evaluation must never count as selecting a candidate.
  const takes = inputs.map(input=>and([safe,or(routes.map(r=>r.when)),
    ...routes.map(r=>implies(r.when,r.value ?
      and([...input].map(([name,f])=>eq(f.term,r.value.get(name).term))) : "false"))]));
  const domain = and([h.domain,h.valid]);
  const both = and(row.slots.map(s=>h.vars[marker(s)]));
  const issued = or(routes.filter(r=>r.issued).map(r=>r.when));
  const unequal = not(and(fields.map(f=>eq(f.left,f.right))));
  return {h,row,fields,takes,domain,both,issued,unequal,guards:guards?.names,
    guarded:routes.filter(r=>r.body)};
}

// A three-copy product. The existential variables for hidden payloads
// of absent constructors remain arbitrary. They cannot affect a match.
export function choiceProduct(plan,q,at=0) {
  const {h,row,fields,takes,domain,both,issued,unequal} = q;
  const joint = x=>rename(x,at);
  const single = row.slots.map((_,i)=>{
    const copy = x=>rename(x,at+i+1);
    const absent = row.slots[1-i];
    const links = Object.entries(h.vars).flatMap(([key,x])=>{
      if (key===marker(absent)) return [not(copy(x))];
      if (key.startsWith("saved."+absent+".#Some.")) return [];
      return [eq(copy(x),joint(x))];
    });
    return and([...links,copy(domain),copy(takes[i])]);
  });
  function selected(i) {
    const take = joint(takes[i]);
    if (!q.guarded.length) return take;
    const alone = x=>rename(x,at+i+1);
    // The two decisions may take different routes or send at different
    // lines. Compare every joint/solo route pair which can be active.
    const agree = [];
    for (const a of q.guarded) for (const b of q.guarded) {
      const same = and(a.body.map((x,j)=>eq(joint(x),alone(b.body[j]))));
      agree.push(implies(and([joint(a.when),alone(b.when)]),same));
    }
    return and([take,...agree]);
  }
  const defs = {
    eligible:and([joint(domain),joint(both),...single]),
    first:selected(0),second:selected(1),different:joint(unequal),
    missing:joint(and([domain,not(both),issued])),
    together:joint(and([domain,both,unequal,or(takes)])),
  };
  const notes = "; "+row.state+" on "+row.event+" L"+row.line+", "+row.slots.join(" and ")+
    " -> "+(row.operation ? row.operation+"."+row.field : row.to)+"\n"+
    "; Copies "+[at,at+1,at+2].join(", ")+" = both, first alone, second alone\n"+
    Object.entries(h.vars).map(([k,x])=>"; "+x+" = "+k+"\n").join("");
  const head = notes + [at,at+1,at+2].map(i=>rename(plan.smt,i)).join("")+
    Object.entries(defs).map(([name,term])=>"(define-fun "+name+" () Bool "+term+")\n").join("");
  return {head,fields:fields.map(f=>({...f,left:joint(f.left),right:joint(f.right)}))};
}

export const relation = (f,op)=>"("+op+" "+f.left+" "+f.right+")";
const equal = f=>relation(f,"=");
export const better = (f,side)=>relation(f,(f.order==="ascending")===(side===0) ? "<" : ">");

// At each depth ask which field decides *despite arbitrary changes to
// all the other fields*. Continue on ties only. Require support for both
// directions. A correlated field may give another equivalent description.
function infer(fields,check,bounds) {
  let remaining = fields.filter(f=>ordered(f.type));
  const keys = [];
  for (;;) {
    const tied = and(["eligible",...keys.map(equal)]);
    const [distinct,left,right] = check([and([tied,"different"]),and([tied,not("first")]),and([tied,not("second")])]);
    if (left==="unsat" || right==="unsat") {
      const tie = distinct==="sat" ? Number(left!=="unsat") : null;
      return {keys,tie};
    }
    requireThat(keys.length<bounds.depth && remaining.length,"No supported priority order");
    const tests = remaining.flatMap(f=>["<",">"].flatMap(op=>{
      const premise = and([tied,relation(f,op)]);
      return [premise,and([premise,not("first")]),and([premise,not("second")])];
    }));
    const result = check(tests);
    let next;
    for (const [i,f] of remaining.entries()) {
      const [lt,ll,lr,gt,gl,gr] = result.slice(6*i,6*i+6);
      if (lt!=="sat" || gt!=="sat") continue;
      if (ll==="unsat" && gr==="unsat") next={...f,order:"ascending"};
      if (lr==="unsat" && gl==="unsat") next={...f,order:"descending"};
      if (next) break;
    }
    requireThat(next,"No supported priority order");
    keys.push(next);
    remaining = remaining.filter(f=>f.path!==next.path);
  }
}

// The archived refutation starts over with one lexicographic formula.
// There are no assumptions from the search or the example generator.
function certificate({keys,tie}) {
  let rule = tie===1 ? "second" : "first";
  for (const key of keys.toReversed()) rule = "(ite "+equal(key)+" "+rule+" (ite "+
    better(key,0)+" first second))";
  const cases = keys.flatMap((key,i)=>[0,1].map(side=>({
    name:key.path+" "+key.order+" favours "+(side ? "second" : "first"),
    term:and(["eligible",...keys.slice(0,i).map(equal),better(key,side)]),
  })));
  const tied = and(["eligible",...keys.map(equal),"different"]);
  if (tie!==null) cases.push({name:"distinct records tied on all priorities",term:tied});
  return [...cases,{name:"exception to complete rule",term:and(["eligible",not(rule)]),expected:"unsat"},
    ...(tie===null ? [{name:"distinct records could tie",term:tied,expected:"unsat"}] : [])];
}

export function proveChoice(plan,p,job,bounds,stats,out,index) {
  requireThat(plan.smt.length*3<=bounds.bytes,"Choice header too large");
  const q = decision(plan,p,job,bounds);
  const {head,fields} = choiceProduct(plan,q);
  function check(terms) {
    requireThat((stats.queries+=terms.length)<=bounds.queries,"Choice query limit");
    const answers = solve(head+terms.map(test).join(""),bounds).split("\n");
    requireThat(answers.length===terms.length && answers.every(x=>x==="sat" || x==="unsat"),
      "Incomplete choice solver response");
    return answers;
  }
  const [possible,missing,together] = check([and(["eligible","different"]),"missing","together"]);
  let questions,rule;
  if (possible==="sat") {
    try { rule = infer(fields,check,bounds); }
    catch (e) {
      if (q.guards) throw new Error("Could not prove priorities with the same guarded request. "+e.message);
      throw e;
    }
    questions = certificate(rule);
  } else {
    requireThat(missing==="unsat" && together==="sat","No two distinguishable records qualify independently");
    questions = [{name:"select with both present",term:"together"},
      {name:"issue with at least one missing",term:"missing",expected:"unsat"}];
  }
  const script = head+questions.map(t=>"; "+t.name+"\n"+test(t.term)).join("");
  const expected = questions.map(t=>t.expected ?? "sat");
  requireThat(solve(script,bounds)===expected.join("\n"),"Choice certificate replay failed");
  const proof = {digest:hash(script),expected,questions:questions.map(t=>t.name)};
  if (out) {
    proof.file = "choice-"+index+".smt2";
    writeFileSync(join(out,proof.file),script,{flag:"wx"});
  }
  const {row} = job;
  row.proof = proof;
  if (rule) {
    if (q.guards) row.guards = q.guards;
    row.order = rule.keys.map(({path,type,order})=>({path,type,order}));
    row.tie = rule.tie===null ? null : row.slots[rule.tie];
  } else row.requiresBoth = true;
  row.status = "conditional";
  return q;
}

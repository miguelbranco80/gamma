// Compare two copies of the same checked decisions. Only the designated
// scalar may change in the initial read reply, and both take the same exit.
// Later inputs and clocks match. Do not assume a service echoes any field.
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {enforcedProgram} from "./compare-rules.mjs";
import {checkEffects,CoverageError} from "./decision-coverage.mjs";
import {typeOf} from "./guard-reference.mjs";
import {comparisonHeader,declarations} from "./guard-query.mjs";
import {inductRelations,inductionPlan,relationCertificate} from "./induction.mjs";
import {and,invariant,or} from "./induction-logic.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {dependencies} from "./numeric-thresholds.mjs";
import {activePayload} from "./prerequisites.mjs";
import {coordinates,wire} from "./receipt-origin-model.mjs";
import {freshReplyStates} from "./reply-fifo.mjs";
import {replyInventory} from "./reply-inventory.mjs";
import {checkedEchoes} from "./request-echoes.mjs";
import {query,wrong} from "./reply-result.mjs";
import {rename,solve} from "./source-prefix.mjs";

const limit={roots:48,edges:1024,bytes:12<<20};
const fileName="reply-influence.smt2";
const twin=x=>rename(x,"pair");
const not=x=>"(not "+x+")";
const eq=(a,b)=>"(= "+a+" "+b+")";
const sameSide=(x,y)=>eq(x,twin(y));
const stamp=({evidence,...r})=>hash(JSON.stringify(r));

// Equal concatenation operands give equal text. Nothing else about
// appendText is assumed. Integer string atoms have the same dictionary.
function header(plan) {
  declarations(plan);
  const source=comparisonHeader(plan,[{text:true,usedWords:[]}]);
  const scalar=source.split("\n").filter(s=>/^\((?:declare-const|define-fun) [xt]\d+ /.test(s));
  requireThat(scalar.length===plan.smt.trim().split("\n").length,"Incomplete paired definitions");
  const text=scalar.join("\n")+"\n";
  return "(declare-fun appendText (Int Int) Int)\n"+text+twin(text);
}

function prepare(plan,p) {
  checkEffects(plan);
  const {machine,layout}=p;
  freshReplyStates(plan,p);
  const {inputs,fields}=replyInventory(plan,p);
  requireThat(!plan.gaps.length && !machine.local && !machine.keyedReplies?.size && !machine.source.task &&
    !Object.values(machine.source.states).some(s=>s.defer.length) &&
    !plan.assignments.open && !plan.assignments.unlisted && plan.guards.checked===plan.guards.branches &&
    plan.handlers.every(h=>h.ambient && !h.ambient.bind && !h.ambient.cancel && !h.openGuard),
    "Need checked standalone decisions without deferred or keyed input");
  requireThat(fields.length && fields.every(f=>!f.unsupported && f.type!=="Option") &&
    plan.viewProjection?.open===0 && !plan.viewProjection.noResult,"Need checked scalar views");
  const views=fields.map(f=>[f.view,...f.to].join("."));
  const writes=new Map();
  const roots=[];
  for (const h of plan.handlers) for (const r of h.routes) {
    requireThat(fields.every((f,i)=>r.views?.shape[views[i]]===typeOf(f.type) && r.views.fields[views[i]]) &&
      r.sends.filter(s=>s.kind==="write").length<=1,"Incomplete view or multiple writes on an exit");
    for (const s of r.sends) if (s.kind==="write") {
      const body=layout.operations[s.operation].payload;
      const leaves=body?.[0]==="record" && !Object.keys(body[1]).length?[]:coordinates(layout,body,"sent",s.shape);
      const keys=leaves.map(f=>f.key);
      requireThat(keys.every(k=>s.fields[k]) && s.timeout && s.when &&
        (!writes.has(s.operation) || same(writes.get(s.operation),keys)),"Incomplete write");
      writes.set(s.operation,keys);
    }
  }
  for (const {state,event,mode,operation,handling,tag} of inputs) {
    if (mode!=="read" || handling!=="on") continue;
    const reply=layout.operations[operation].replies[tag];
    if (!reply || !plan.replySchema.pending.some(([t,k])=>t===state && k===operation)) continue;
    const h=plan.handlers.find(a=>a.from===state && a.event===event);
    for (const {key} of coordinates(layout,reply,"input",h.shape)) {
      requireThat(h.vars[key],"Unknown reply coordinate");
      for (const r of h.routes) roots.push({h,r,key,edges:[]});
    }
  }
  return {roots,views,writes};
}

// Compare only active payloads. If a tag itself is absent, never use a
// fictitious inactive member to strengthen the next state's invariant.
function equalAt(a,b,k) {
  const test=a[k] && b[k]?sameSide(a[k],b[k]):"false";
  if (!k.includes("#")) return test;
  requireThat(k.split(".").every(s=>!s.startsWith("#") ||
    /^#(Some|Ok|Err|isSome|isOk|is_\w+|as_\w+)$/.test(s)),"Unsupported payload coordinate");
  const active=x=>activePayload(x,[k],"true");
  const left=active(a),right=active(b);
  if (left==="false" || right==="false") {
    requireThat(test==="false","Missing paired payload tag");
    return "false";
  }
  return "(=> "+and([left,twin(right)])+" "+test+")";
}

const saved=k=>k==="saved" || k.startsWith("saved.");
function input(h,change) {
  return and([h.domain,twin(h.domain),...Object.keys(h.vars).flatMap(k=>
    k===change?[wrong(h.vars[k],twin(h.vars[k]))]:change || !saved(k)?[equalAt(h.vars,h.vars,k)]:[])]);
}

function model(plan,roots) {
  const tags=new Map(plan.states.map(s=>[s.tag,Object.keys({...s.shape,...s.slots})]));
  let preamble=header(plan),n=0;
  const names=new Map();
  function name(x) {
    if (!names.has(x)) {
      const id="shared"+names.size;
      preamble+="(define-fun "+id+" () Bool "+x+")\n";
      names.set(x,id);
    }
    return names.get(x);
  }
  const columns=(tag,a,b)=>Object.fromEntries(tags.get(tag).map(k=>[k,name(equalAt(a,b,k))]));
  // The observation can start anywhere. Even when all candidate pairs
  // turn out impossible, this starting point itself remains feasible.
  const steps=[{id:"begin",h:{from:null,vars:{}},r:{to:"begin",line:0},guard:"true",pre:{},post:{}}];
  const states=new Map([["begin",{tag:"begin",facts:[],excluded:true}]]);
  const bySource=Map.groupBy(plan.handlers,h=>h.from);
  const incoming=Map.groupBy(plan.handlers.flatMap(h=>h.routes),r=>r.to);
  // Reuse a continuation when a changed input seems absent from all
  // assignments. Grouping only adds obligations. Every seed is checked.
  const used=dependencies(plan.smt);
  const families=Map.groupBy(roots,x=>used(x.h,Object.values(x.r.updates)).some(([k])=>k===x.key)?x:x.r.to);
  for (const [i,group] of [...families.values()].entries()) {
    const todo=new Set(),later=[];
    const label=t=>i+"_"+t;
    function edge(h,r,q,change,edges) {
      requireThat(++n<=limit.edges,"Too many continuation edges");
      const guard=name(and([input(h,change),r.when,twin(q.when)]));
      const from=change?"begin":label(h.from);
      const pre=change?{}:columns(h.from,h.vars,h.vars);
      requireThat(change || tags.get(h.from).every(k=>h.vars[k]),"Incomplete saved state");
      const e={guard,from,pre,r,q,seed:!!change};
      edges.push(e);
      // A split is tested on this edge. It cannot establish any later
      // same-state relation. Only the same tag has a common handler table.
      if (r.to!==q.to) return;
      if (!todo.has(r.to)) {
        todo.add(r.to);
        const facts=tags.get(r.to).map(a=>({a,op:"==",b:true}));
        // Forgetting equality alone permits a changed value to become
        // equal again even on a direct copy. Try disequality too, only
        // for unconditional scalars projected on every incoming exit.
        for (const a of tags.get(r.to)) if (!a.includes("#") && incoming.get(r.to).every(x=>x.updates[a]))
          facts.push({a,op:"==",b:false});
        const tag=label(r.to);
        states.set(tag,{tag,facts,excluded:true});
      }
      const post=columns(r.to,r.updates,q.updates);
      if (change) e.store=not(and(Object.values(post)));
      steps.push({id:"rel"+steps.length,h:{...h,from},r:{...r,to:label(r.to)},guard,pre,post});
    }
    for (const {h,r,key,edges} of group) edge(h,r,r,key,edges);
    for (const t of todo) for (const h of bySource.get(t)??[])
      for (const r of h.routes) for (const q of h.routes) edge(h,r,q,undefined,later);
    for (const root of group) root.edges.push(...later);
  }
  return {header:preamble,states,steps,operations:[],rules:[]};
}

function futureWrites(plan,op) {
  const tags=new Set();
  for (;;) {
    const size=tags.size;
    for (const h of plan.handlers) if (h.routes.some(r=>tags.has(r.to) || r.sends.some(s=>s.operation===op)))
      tags.add(h.from);
    if (size===tags.size) return tags;
  }
}

function compareWrite(r,q,operation,fields) {
  const find=x=>x.sends.find(s=>s.operation===operation);
  const a=find(r),b=find(q);
  if (!a && !b) return {};
  const presence=wrong(a?.when??"false",b?twin(b.when):"false");
  if (!a || !b) return {presence};
  const both=and([a.when,twin(b.when)]);
  const deadline=a.safeUntil && b.safeUntil?sameSide(a.safeUntil,b.safeUntil):
    a.safeUntil || b.safeUntil?"false":"true";
  const metadata=and([sameSide(a.timeout,b.timeout),deadline]);
  const equal=fields.map(k=>sameSide(a.fields[k],b.fields[k]));
  const body=and([both,not(and(equal))]);
  return {presence,both,body,metadata:and([both,not(metadata)]),
    fields:equal.map(x=>and([both,not(x)])),
    only:equal.map((x,i)=>and([both,not(x),metadata,...equal.filter((_,j)=>j!==i)]))};
}

function prove(plan,{roots,views,writes},out) {
  const m=model(plan,roots);
  const {stats,proof}=inductRelations(m),certificate=relationCertificate(m);
  requireThat(certificate.startsWith(m.header) && proof.digest===hash(certificate),"Different continuation proof");
  let script=m.header+"(push 1)\n"+certificate.slice(m.header.length)+"(pop 1)\n",id=0;
  const terminal=new Set(plan.states.filter(s=>s.terminal).map(s=>s.tag));
  const later=new Map([...writes.keys()].map(op=>[op,futureWrites(plan,op)]));
  const questions=[],queries=new Map();
  for (const {h,r,key,edges} of roots) {
    const paths=new Map();
    const ask=(name,when)=>{
      if (!paths.has(name)) paths.set(name,[]);
      if (when) paths.get(name).push(when);
    };
    const change=wire(key).split(".").slice(1).join(".");
    script+="; "+h.from+" on "+h.event+" L"+r.line+" / "+change+"\n";
    for (const e of edges) {
      const {from,pre,r:a,q:b,seed,guard}=e;
      if (!e.enabled) {
        e.enabled="can"+id++;
        script+="(define-fun "+e.enabled+" () Bool "+and([invariant(m.states.get(from),pre),guard])+")\n";
      }
      const {enabled}=e;
      const test=(name,term)=>ask(name,term && term!=="false" && and([enabled,term]));
      const split=a.to!==b.to;
      const changedView=or(views.map(k=>not(sameSide(a.views.fields[k],b.views.fields[k]))));
      if (seed) {
        ask("pair",enabled);
        test("store",e.store);
        test("viewNow",changedView);
        ask("viewLater");ask("split");
      } else {
        test("split",split?"true":undefined);
        test("viewLater",split && (!terminal.has(a.to) || !terminal.has(b.to))?"true":changedView);
      }
      for (const [op,fields] of writes) {
        const x=compareWrite(a,b,op,fields);
        // After a split even one side could issue an unmatched write.
        // A later *pair* of writes would need a path on both sides.
        // The writes on the splitting step itself are always checked.
        const left=later.get(op).has(a.to),right=later.get(op).has(b.to);
        const submit=(property,term)=>{
          const beyond=property==="presence"?left || right:left && right;
          test(op+" "+property,split && beyond?"true":term);
        };
        if (seed) {
          submit("now",or([x.presence,x.metadata,x.body].filter(Boolean)));
          for (const property of ["presence","both","body","metadata"]) ask(op+" "+property);
          for (const k of fields) for (const part of ["field","only"]) ask(op+" "+part+" "+wire(k));
        } else {
          for (const property of ["presence","both","body","metadata"]) submit(property,x[property]);
          for (const [i,k] of fields.entries()) {
            submit("field "+wire(k),x.fields?.[i]);submit("only "+wire(k),x.only?.[i]);
          }
        }
      }
    }
    const checks={};
    for (const [name,parts] of paths) {
      const term=or(parts);
      if (!queries.has(term)) {
        queries.set(term,queries.size+2);
        script+="; "+name+"\n"+query(term);
      }
      checks[name]=queries.get(term);
    }
    requireThat(script.length<limit.bytes,"Continuation certificate too large");
    questions.push({state:h.from,event:h.event,field:change,route:h.routes.indexOf(r),line:r.line,to:r.to,checks});
  }
  const expected=solve(script,limit).split("\n");
  const rows=classify(questions,expected);
  const evidence={solver:proof.solver,digest:hash(script),expected};
  if (out) {
    writeFileSync(join(out,fileName),script,{flag:"wx"});
    evidence.file=fileName;
  }
  return {rows,stats,proof:evidence};
}

function classify(rows,answers) {
  requireThat(same(answers.slice(0,2),["sat","unsat"]) && answers.every(x=>x==="sat" || x==="unsat"),
    "Uncertified continuation relation");
  const used=new Set();
  const results=rows.map(({claims,...r})=>({...r,claims:Object.fromEntries(Object.entries(r.checks).map(([k,i])=>{
    requireThat(Number.isInteger(i) && i>=2 && i<answers.length,"Missing continuation answer");
    used.add(i);
    return [k,answers[i]==="unsat"?"excluded":"open"];
  }))}));
  requireThat(used.size+2===answers.length,"Incomplete continuation answers");
  return results;
}

export async function replyInfluence(compiler,file,digest,out,echoes) {
  const report={digest,limit,selection:echoes?"request echoes":"all scalar read replies",scope:"Paired successful standalone decisions. One read reply field differs on the same exit. Equal later handled inputs and clock values. No claim about autonomous delivery, eligibility or external services."};
  try {
    const plan=inductionPlan(compiler,file,digest,{views:true});
    if (!plan.replySchema.operations.some(o=>o.mode==="read")) return;
    report.digest=plan.digest;
    const selected=prepare(plan,await enforcedProgram(compiler,file));
    // The earlier proof may select questions, never constrain a pair.
    if (echoes) {
      const rows=checkedEchoes(echoes,plan.digest);
      selected.roots=selected.roots.filter(({h,r,key})=>rows.some(q=>q.event===h.event &&
        q.from===h.from && q.route===h.routes.indexOf(r) && q.line===r.line && q.to===r.to &&
        q.entered===r.entered && q.field===wire(key).slice(6)));
      requireThat(rows.length && selected.roots.length===rows.length,"Different echo inventory");
    }
    if (!selected.roots.length) return;
    requireThat(selected.roots.length<=limit.roots,"Too many initial pairs");
    Object.assign(report,prove(plan,selected,out),{status:"analyzed"});
    report.evidence=stamp(report);
  } catch (error) {
    report.status=error instanceof CoverageError?"disagreement":"unverified";
    report.error=error.message.slice(0,250);
  }
  return report;
}

export function checkedInfluence(report,digest,out) {
  try {
    if (!digest || report?.digest!==digest || report.status!=="analyzed" || report.evidence!==stamp(report)) return [];
    const {rows,proof}=report;
    if (!rows.length || rows.length>limit.roots || !same(rows,classify(rows,proof.expected)) ||
        !/^[0-9a-f]{64}$/.test(proof.digest) ||
        out && (proof.file!==fileName || hash(readFileSync(join(out,fileName)))!==proof.digest)) return [];
    return rows;
  } catch {return [];}
}

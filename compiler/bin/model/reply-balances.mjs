// A balance may increase and decrease over many replies. While a
// request waits it may be split in two or recoverable as a constant.
// Prove tenable representations on *all* entries before using them.
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {checkEffects} from "./decision-coverage.mjs";
import {and,or,invariant} from "./induction-logic.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {query} from "./reply-result.mjs";
import {replyCycles,replyFields as fields} from "./reply-totals.mjs";

const limits={layouts:128,paths:4096,facts:96,checks:4096,rounds:24,bytes:8<<20};
const stamp=({evidence,...body})=>hash(JSON.stringify(body));
// Bind the actual field choices and source answers to the certificate,
// separately from the checksum of the exported report.
const basis=(f,requires,rows)=>hash(JSON.stringify([f.digest,requires,rows,
  ...[f.guards,f.assignments].map(x=>[x.rows,x.proof?.digest,x.proof?.expected])]));
const label=id=>"; Reply balance basis SHA256 "+id+"\n";
const key=({from,event,to})=>JSON.stringify([from,event,to]);
const le=(x,y)=>"(<= "+x+" "+y+")";
const no=x=>"(not "+x+")";
const scalar=(vars,k)=>{
  requireThat(Object.hasOwn(vars,k) && vars[k],"Missing balance term");
  return vars[k];
};
const sum=(names,vars)=>!names.length?"0":names.map(k=>scalar(vars,k)).reduce((x,y)=>"(+ "+x+" "+y+")");
const terms=names=>names.flatMap((x,i)=>[[x],...names.slice(i+1).map(y=>[x,y])]);

function layouts(plan,opening,paths) {
  let choices=[{}];
  const bounds=[];
  for (const {tag,terminal,shape} of plan.states) {
    const saved=fields(shape,"saved");
    requireThat(saved.length<=limits.facts,"Large balance record");
    let options=terms(saved);
    for (const names of options) bounds.push({tag,names});
    // An absent number in a live state is not a stop. Try both zero
    // and the opening amount and prove either on entry, as usual.
    if (!options.length) options=terminal?[null]:[[],[opening]];
    requireThat(bounds.length<=limits.facts && choices.length*options.length<=limits.layouts &&
      choices.length*options.length*paths<=limits.paths,"Too many balance candidates");
    choices=choices.flatMap(c=>options.map(names=>({...c,[tag]:names})));
  }
  return {choices,bounds};
}

function edgesFor(model,opening) {
  return model.steps.map(({h,r,pre},i)=>{
    const start=h.from===null;
    const max=!start && opening.startsWith("init.") ? "opening" : scalar(h.vars,opening);
    const guard=and([h.domain,r.when,le("0",max)]);
    const route={from:h.from,event:h.event,to:r.to};
    // A positive amount cannot rely on a waiting state that the
    // independently certified induction has already ruled out. Keep
    // the universal arithmetic checks on their original wider domain.
    const valid=and([h.valid,invariant(model.states.get(h.from),pre)]);
    return {route,start,max,guard,valid,id:"bal"+i,line:r.line,
      before:{...h.vars,[opening]:max},after:{...r.updates,[opening]:max}};
  });
}

// Keep the auxiliary capacity facts private to this proof. For instance
// "available + offered <= stock" can be needed to justify the credit.
// Reject a candidate if *any* incoming arm can violate it. Loss of one
// hypothesis can invalidate others, including in earlier states.
function strengthen(edges,bounds,header,check) {
  const holds=(f,vars,e)=>le(sum(f.names,vars),e.max);
  const prior=e=>and(bounds.filter(f=>f.tag===e.route.from).map(f=>holds(f,e.before,e)));
  const fail=f=>or(edges.filter(e=>e.route.to===f.tag).map(e=>
    and([e.guard,prior(e),no(holds(f,e.after,e))])));
  for (let i=0;bounds.length;i++) {
    requireThat(i<limits.rounds,"Balance strengthening did not converge");
    const answers=check(header,bounds.map(fail));
    if (answers.every(x=>x===false)) break;
    bounds=bounds.filter((_,i)=>answers[i]===false);
  }
  let definitions="";
  for (const e of edges) definitions+="; "+key(e.route)+" at L"+e.line+"\n(define-fun "+e.id+
    " () Bool "+and([e.guard,prior(e)])+")\n";
  return {bounds,definitions,violation:or(bounds.map(fail))};
}

function test(e,carrier,change) {
  const {from,to}=e.route;
  if (carrier[to]===null) {
    requireThat(!e.start && !change,"Balance stops on a counted step");
    return {bad:"false",excess:"false"};
  }
  const after=sum(carrier[to],e.after);
  const before=e.start?e.max:sum(carrier[from],e.before);
  const amount=change?scalar(e.before,change.field):"0";
  const expected=change?"("+(change.sign<0?"-":"+")+" "+before+" "+amount+")":before;
  const holds=and([le("0",after),le("0",amount),"(= "+after+" "+expected+")"]);
  return {bad:and([e.id,no(holds)]),excess:and([e.id,no(le(after,e.max))]),
    positive:change && and([e.id,e.valid,"(> "+amount+" 0)"])};
}

// Group by source, event and destination. A second exit to the same
// destination may invalidate an otherwise convincing update.
function discover(plan,model,cycles,opening,check) {
  const {steps}=model;
  const {bounds,choices}=layouts(plan,opening,steps.length);
  const edges=edgesFor(model,opening);
  const header=model.header+"(declare-const opening Int)\n";
  const extra=strengthen(edges,bounds,header,check);
  const pool=new Set();
  const ask=q=>{
    requireThat(pool.size<limits.checks,"Too many balance equations");
    pool.add(q);
    return q;
  };
  const groups=[...Map.groupBy(edges,e=>key(e.route)).values()].map(group=>{
    const route=group[0].route,options=[null];
    const cycle=cycles.find(x=>key(x)===key(route));
    if (cycle) {
      const h=steps.find(s=>s.h.from===route.from && s.h.event===route.event).h;
      for (const field of [...cycle.inputs,...fields(h.shape,"saved")])
        for (const sign of [-1,1]) options.push({...route,sign,field});
    }
    return {group,options};
  });
  const guesses=choices.map(carrier=>groups.map(({group,options})=>options.map(change=>{
    const qs=group.map(e=>test(e,carrier,change));
    return {change,bad:ask(or(qs.map(q=>q.bad))),
      positive:change && ask(or(qs.map(q=>q.positive))),
      excess:ask(or(qs.map(q=>q.excess)))};
  })));
  const tests=[...pool],prefix=header+extra.definitions;
  requireThat(prefix.length+tests.join("").length<=limits.bytes,"Large balance search");
  const answers=check(prefix,tests);
  const result=new Map(tests.map((q,i)=>[q,answers[i]]));
  const laws=[];
  for (const [i,groups] of guesses.entries()) {
    const selected=groups.map(g=>g.find(x=>result.get(x.bad)===false &&
      (!x.change || result.get(x.positive)===true)));
    if (!selected.every(Boolean)) continue;
    const changes=selected.flatMap(x=>x.change?[x.change]:[]);
    if (new Set(changes.map(x=>x.sign)).size!==2) continue;
    const capped=selected.every(x=>result.get(x.excess)===false);
    laws.push({opening,carrier:choices[i],changes,capped});
  }
  return {laws,extra,edges,candidates:choices.length};
}

// Forget the search answers. Rebuild the conjunction from just the
// retained field choices, the auxiliary facts and the complete inventory.
function certify(plan,header,results,base,solve,out) {
  const id=basis(plan,base.digest,results.flatMap(r=>r.laws));
  let script=label(id)+header+"(declare-const opening Int)\n";
  const expected=[];
  for (const {laws,edges,extra} of results) if (laws.length) {
    script+="(push 1)\n; Auxiliary bounds "+JSON.stringify(extra.bounds)+"\n"+extra.definitions;
    for (const law of laws) {
      const changes=new Map(law.changes.map(x=>[key(x),x]));
      const tests=edges.map(e=>test(e,law.carrier,changes.get(key(e.route))));
      const witnesses=[or(edges.filter(e=>e.start).map(e=>and([e.id,e.valid]))),
        ...law.changes.map(x=>or(edges.flatMap((e,i)=>key(x)===key(e.route)?[tests[i].positive]:[])))];
      const fails=[extra.violation,...tests.map(t=>t.bad),...law.capped?tests.map(t=>t.excess):[]];
      script+="; "+JSON.stringify(law)+"\n; Start, positive updates, joint violation\n"+
        witnesses.map(query).join("")+query(or(fails));
      expected.push(...witnesses.map(()=>"sat"),"unsat");
      requireThat(script.length<=limits.bytes,"Large balance certificate");
    }
    script+="(pop 1)\n";
  }
  requireThat(solve(script).replaceAll("\r","")===expected.join("\n"),"Could not certify reply balances");
  const proof={digest:hash(script),solver:base.solver,expected,requires:base.digest,basis:id,
    guards:plan.guards.proof?.digest,assignments:plan.assignments.proof?.digest};
  if (out) {
    proof.file="reply-balances.smt2";
    writeFileSync(join(out,proof.file),script,{flag:"wx"});
  }
  return proof;
}

const complete=x=>Number.isSafeInteger(x.guards?.branches) && x.guards.checked===x.guards.branches &&
  (!x.guards.checked || x.guards.proof?.digest) && x.assignments?.open===0 && x.assignments.unlisted===0 &&
  x.assignments.checked+x.assignments.inactive===x.assignments.fields && !!x.assignments.proof?.digest;
export function replyBalances(plan,model,check,solve,out,base) {
  const launch=plan.handlers.find(h=>h.from===null);
  const origins=[...fields(plan.context,"start"),...fields(launch?.shape??{},"init")];
  if (!origins.length) return;
  const cycles=replyCycles(model);
  if (cycles.length<2) return;
  checkEffects(plan);
  try {
    requireThat(!plan.gaps.length && complete(plan) && model.steps.every(s=>s.h.valid) && origins.length<=8,
      "Need complete checked balance terms");
    const results=origins.map(k=>discover(plan,model,cycles,k,check));
    const rows=results.flatMap(r=>r.laws);
    const report={status:rows.length?"proved":"open",digest:plan.digest,rows,paths:model.steps.length,
      candidates:results.reduce((n,r)=>n+r.candidates,0),
      scope:"Fresh committed decisions, including replay. Sum the listed reply changes while the balance is observed.",
      limits:"No proof of reply reachability, service accuracy, physical stock or a limit on cumulative debits."};
    if (rows.length) report.proof=certify(plan,model.header,results,base,solve,out);
    return {...report,evidence:stamp(report)};
  } catch (err) {
    return {status:"unverified",rows:[],error:err.message.slice(0,200)};
  }
}

export function checkedBalances(facts,dir) {
  const r=facts?.replyBalances,p=r?.proof;
  if (facts?.status!=="proved" || r?.status!=="proved" || !complete(facts) ||
      !r.digest || r.digest!==facts.digest || !p?.digest || !p.requires || p.requires!==facts.proof?.digest ||
      p.guards!==facts.guards?.proof?.digest || p.assignments!==facts.assignments?.proof?.digest ||
      !same(facts.proof.expected,["sat","unsat"]) || !Array.isArray(r.rows) || !r.rows.length ||
      r.evidence!==stamp(r) || p.basis!==basis(facts,p.requires,r.rows) ||
      !same(p.expected,r.rows.flatMap(x=>["sat",...x.changes.map(()=>"sat"),"unsat"]))) return [];
  if (dir) {
    try {
      for (const [name,proof] of [["induction",facts.proof],["reply-balances",p],
        ["source-guards",facts.guards.proof],["source-assignments",facts.assignments.proof]]) {
        if (!proof) continue;
        if (proof.file!==name+".smt2") return [];
        const bytes=readFileSync(join(dir,proof.file));
        if (hash(bytes)!==proof.digest || (proof===p && !bytes.toString("utf8").startsWith(label(p.basis)))) return [];
      }
    } catch {return [];}
  }
  return r.rows;
}

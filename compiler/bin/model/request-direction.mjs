// Compare an issued record against the saved one at that decision.
// Nominal types suggest fields, never a relation. Include all queue
// sites for this handler, even when there are several on one route.
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {enforcedProgram} from "./compare-rules.mjs";
import {checkEffects,CoverageError} from "./decision-coverage.mjs";
import {comparisonHeader,declarations,sourceCases} from "./guard-query.mjs";
import {and,numeric,or} from "./induction-logic.mjs";
import {inductionPlan,sourceFacts} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {freshReplyStates} from "./reply-fifo.mjs";
import {query} from "./reply-result.mjs";
import {recordQuestions} from "./request-records.mjs";
import {solve} from "./source-prefix.mjs";

const fileName="request-direction.smt2";
const cap={bytes:8<<20,rows:24,hints:20};
const stamp=({evidence,...x})=>hash(JSON.stringify(x));
const max=BigInt(Number.MAX_SAFE_INTEGER);
const literal=n=>BigInt(n)<0?"(- "+(-BigInt(n))+")":String(n);

// Offsets are candidate questions. Every bound must survive a direct
// counterexample query. Always ask about both strict directions and zero.
function candidates(plan,type) {
  const magnitude=type==="Nat"?max:2n*max;
  const ns=new Set([0n,1n,magnitude]);
  for (const n of plan.constants) if (Number.isSafeInteger(n) && ns.size+2<cap.hints) {
    ns.add(BigInt(Math.abs(n)));
    ns.add(BigInt(Math.abs(n))+1n);
    // A guard that computes x + k can narrow the opposite end too.
    ns.add(magnitude-BigInt(Math.abs(n)));
  }
  return [...ns].sort((a,b)=>a<b?-1:a>b?1:0).flatMap(n=>n?[n,-n]:[n]).map(String);
}

function questions(plan,p,outgoing) {
  const gaps=new Set(),rows=[],seen=new Map();
  const groups=recordQuestions(p,plan,outgoing,gaps);
  for (const {h,parts,rows:records} of groups) for (const r of records) {
    if (!r.name || r.kind!=="write" || !(r.source==="saved" || r.source.startsWith("saved."))) continue;
    const {from,event,operation,name}=r;
    const lines=parts.map(({s})=>s.line);
    for (const {a,b,type} of r.fields) if (numeric(type)) {
      const key=JSON.stringify([from,event,operation,a,b]);
      if (seen.has(key)) {
        seen.get(key).names.push(name);
        continue;
      }
      requireThat(rows.length<cap.rows && h.vars[b] && h.shape[b]===type &&
        parts.every(({s})=>s.kind==="write" && s.shape[a]===type && s.fields[a] && s.when),
        "Missing or oversized numeric record comparison");
      const bounds=v=>"(<= "+(type==="Nat"?"0":literal(-max))+" "+v+" "+max+")";
      // The pre-state and successful command payload are well typed.
      // Deliberately omit reachability, service rules and other requests.
      const choices=parts.map(({r,s})=>and([h.domain,r.when,s.when,bounds(h.vars[b]),bounds(s.fields[a]),
        "(= delta (- "+s.fields[a]+" "+h.vars[b]+"))"]));
      rows.push({from,event,operation,names:[name],type,sent:a,saved:b,lines,
        candidates:candidates(plan,type),enabled:or(choices)});
      seen.set(key,rows.at(-1));
    }
  }
  const launches=groups.flatMap(g=>g.rows).filter(r=>r.name && r.kind==="read" && r.from===null)
    .flatMap(r=>r.fields.filter(f=>numeric(f.type)).map(f=>({operation:r.operation,name:r.name,field:f.a,init:f.b})));
  return {rows,launches,gaps:[...gaps]};
}

// Branch conditions run before the issue. Reconstruct their evaluation
// requirements in the independent source language. Never assume the
// safety of an unselected arm, or infer a bound from a failed replay.
function domains(plan,rows) {
  const sorts=declarations(plan),reference={...plan,sourceWords:[...plan.strings]};
  const selected=new Map();
  const label=h=>JSON.stringify([h.from,h.event]);
  for (const r of rows) {
    if (selected.has(label(r))) continue;
    const h=plan.handlers.find(h=>label(h)===label(r));
    if (h.routes.length===1) continue;
    const source=plan.guardSource.find(s=>s.state===h.from && s.event===h.event && s.line===h.line);
    const d=source && sourceCases(reference,sorts,h,source);
    requireThat(d,"Missing checked source conditions");
    selected.set(label(r),{text:d.definitions.some(t=>t.includes("(appendText ")),usedWords:d.usedWords,
      script:d.definitions.join("\n")+"\n(assert "+and(d.domain)+")\n"});
  }
  return {header:comparisonHeader(reference,[...selected.values()]),at:r=>selected.get(label(r))?.script??""};
}

function classify(entries,answers) {
  let i=0;
  const excluded=()=>answers[i++]==="unsat";
  requireThat(answers.every(x=>x==="sat" || x==="unsat"),"Unconfirmed numeric comparison");
  const rows=entries.map(({bounds,signs,...r})=>{
    const equal=excluded(),ruled=[];
    for (const n of r.candidates) ruled.push({n,below:excluded(),above:excluded()});
    const {below,above}=ruled.find(x=>x.n==="0");
    const status=b=>b?"excluded":"open";
    const row={...r,signs:{below:status(below),equal:status(equal),above:status(above)}};
    if (!equal || !below || !above) {
      const lower=ruled.filter(x=>x.below).map(x=>BigInt(x.n)).reduce((a,b)=>a>b?a:b);
      const upper=ruled.filter(x=>x.above).map(x=>BigInt(x.n)).reduce((a,b)=>a<b?a:b);
      requireThat(lower<=upper,"Contradictory request bounds");
      row.bounds={lower:String(lower),upper:String(upper)};
    }
    return row;
  });
  requireThat(i===answers.length,"Missing or extra numeric answers");
  return rows;
}

export async function requestDirections(compiler,file,facts,out) {
  try {
    facts??=sourceFacts(compiler,file);
    requireThat(facts?.status==="proved" && facts.digest && facts.outgoing?.status==="analyzed",
      "Missing source request inventory");
    const plan=inductionPlan(compiler,file,facts.digest,{keepGuardSource:true}),p=await enforcedProgram(compiler,file);
    freshReplyStates(plan,p);
    checkEffects(plan);
    requireThat(!plan.gaps.length && !p.machine.local && !p.machine.keyedReplies?.size &&
      plan.assignments.open===0 && !plan.assignments.unlisted && plan.guards.checked===plan.guards.branches,
      "Need complete checked source decisions");
    const {rows,launches,gaps}=questions(plan,p,facts.outgoing);
    if (!rows.length) return;
    const scope=domains(plan,rows);
    let script=scope.header+"\n(declare-const delta Int)\n";
    const entries=[];
    for (const {enabled,...r} of rows) {
      script+="; "+r.from+" on "+r.event+" · "+r.operation+" L"+r.lines.join(",")+" · "+r.sent+" - "+r.saved+"\n";
      script+="(push 1)\n"+scope.at(r)+"(assert "+enabled+")\n"+query("(= delta 0)");
      for (const n of r.candidates) for (const op of ["<",">"]) script+=query("("+op+" delta "+literal(n)+")");
      script+="(pop 1)\n";
      requireThat(script.length<=cap.bytes,"Oversized numeric comparison");
      entries.push(r);
    }
    const expected=solve(script,cap).split("\n");
    const proof={digest:hash(script),expected,solver:facts.proof.solver};
    const report={status:"analyzed",digest:facts.digest,rows:classify(entries,expected),launches,proof,gaps,
      scope:"Sent minus prior saved value. Every well-typed successful issue by the named handler. Open does not establish a possible execution. No assumptions about delivery or service behavior."};
    if (out) {
      writeFileSync(join(out,fileName),script,{flag:"wx"});
      proof.file=fileName;
    }
    return {...report,evidence:stamp(report)};
  } catch (e) {
    return {status:e instanceof CoverageError?"disagreement":"unverified",error:e.message.slice(0,200)};
  }
}

export function checkedDirections(report,digest,out) {
  try {
    const {rows,proof}=report;
    if (digest && report.digest===digest && report.status==="analyzed" && report.evidence===stamp(report) &&
      rows.length && rows.length<=cap.rows && same(rows,classify(rows,proof.expected)) &&
      (!out || proof.file===fileName && proof.digest===hash(readFileSync(join(out,fileName))))) return rows;
  } catch {}
  return [];
}

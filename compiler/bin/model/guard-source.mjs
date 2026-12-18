// Compare both directions of each conditional with an independent
// translation of the source. Never let a projected premise hide a case.
import {AsyncLocalStorage} from "node:async_hooks";
import {spawnSync} from "node:child_process";
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {CoverageError} from "./decision-coverage.mjs";
import {hash} from "./load.mjs";
import {declarations,guardQuery,comparisonHeader} from "./guard-query.mjs";

const cache=new Map();

// The view plan can number a literal differently because it knows
// additional strings. Reuse a certificate only for the identical query.
export function archiveSourceCheck(out,kind,proof,script) {
  let dir=out,name="source-"+kind+".smt2";
  if (out?.base) {
    if (out.base[kind].proof?.digest===proof.digest) return;
    out.alternate[kind]=proof;
    name="view-"+name;
    dir=out.dir;
  }
  if (dir) {
    proof.file=name;
    writeFileSync(join(dir,name),script,{flag:"wx"});
  }
}
export function scalarAnswers(script) {
  const r=spawnSync("z3",["-in","-smt2","-T:3"],{input:script,encoding:"utf8",timeout:5000,maxBuffer:1<<20});
  if (!r.error && !r.status && !r.stderr.trim()) return r.stdout.trim();
}

function mismatch(header,row) {
  const keys=Object.values(row.vars);
  const response=scalarAnswers(header+row.query+"(get-value ("+keys.join(" ")+"))\n")??"";
  const model=new Map([...response.matchAll(/\((x\d+) (?:\(- (\d+)\)|(\d+|true|false))\)/g)]
    .map(([,k,n,v])=>[k,n?"-"+n:v]));
  const sample=Object.entries(row.vars).filter(([,id])=>model.has(id))
    .map(([key,id])=>key+"="+model.get(id)).join(", ");
  throw new CoverageError("Solver branches disagree with the source at "+row.at+
    (sample?" for scalar inputs "+sample:""));
}

// Optional analyses may catch a missing solver. A concrete conflict in
// any of their projections must still stop the enclosing CLI review.
const active=new AsyncLocalStorage();
export async function watchingGuards(review) {
  const scope={};
  return active.run(scope,async()=>{
    try { return await review(); }
    finally { if (scope.error) throw scope.error; }
  });
}

export function checkSourceGuards(plan,out) {
  return withCoverage(()=>compare(plan,out));
}

export function withCoverage(run) {
  try { return run(); }
  catch (error) {
    const scope=active.getStore();
    if (scope && error instanceof CoverageError) scope.error??=error;
    throw error;
  }
}

function compare(plan,out) {
  const branches=plan.handlers.filter(h=>h.routes.length>1);
  const summary={branches:branches.length,checked:0,rows:[]};
  if (!Array.isArray(plan.guardSource)) throw new CoverageError("Missing source guard inventory");
  if (!plan.guardSource.length) return summary;
  const sorts=declarations(plan),rows=[],remaining=new Map();
  const reference={...plan,sourceWords:[...plan.strings]};
  const key=(state,h)=>JSON.stringify([state,h.event,h.line]);
  for (const h of branches) {
    const name=key(h.from,h);
    if (remaining.has(name)) throw new CoverageError("Repeated projected handler at L"+h.line);
    remaining.set(name,h);
  }
  for (const source of plan.guardSource) {
    const name=key(source.state,source),h=remaining.get(name);
    if (!h) throw new CoverageError("Missing or repeated branch at L"+source.line);
    remaining.delete(name);
    // Receipt alternatives partition a single source exit. Deliberate
    // overapproximations may admit both arms. Leave those checks open.
    if (h.openGuard || h.routes.some(r=>r.variant)) continue;
    const row=guardQuery(reference,sorts,h,source);
    if (row) rows.push(row);
  }
  if (!rows.length) return summary;
  const header=comparisonHeader(reference,rows);
  const script=header+rows.map(r=>"(push 1)\n"+r.query+"(pop 1)\n").join("");
  if (script.length>16<<20) return summary;
  const digest=hash(script);
  const answers=cache.get(digest)??scalarAnswers(script)?.split(/\s+/);
  if (!answers) return summary;
  // A timeout in the last query cannot erase an earlier counterexample.
  for (const [i,row] of rows.entries()) if (answers[2*i+1]==="sat") mismatch(header,row);
  if (answers.length!==2*rows.length || answers.some(a=>!["sat","unsat","unknown"].includes(a))) return summary;
  for (const [i,row] of rows.entries()) {
    const [domain,difference]=answers.slice(2*i,2*i+2);
    const checked=domain==="sat" && difference==="unsat";
    if (checked) summary.checked++;
    summary.rows.push({at:row.at,domain,difference,...row.text?{text:"consistent concatenations"}:{}});
  }
  if (cache.size>=32) cache.clear();
  cache.set(digest,answers);
  summary.proof={digest,expected:[...answers]};
  archiveSourceCheck(out,"guards",summary.proof,script);
  return summary;
}

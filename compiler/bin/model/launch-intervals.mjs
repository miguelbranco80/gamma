// One checked declaration and one full argument record. Only a required
// field under plain records can be varied independently of its siblings.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {checkType,mismatch,projection,validate,validationBuild} from "./input-range-checks.mjs";
import {intervalSolver,limits,proveIntervals} from "./launch-interval-proof.mjs";
import {hash,requireThat,wireKey} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {examples} from "./sample-values.mjs";

const stamp = ({evidence,...rest})=>hash(JSON.stringify(rest));
const pathOf = k=>k.split(".").slice(1).map(wireKey);

// Check the real wire path and every enclosing type. An outer refinement
// of a record could constrain its fields jointly, even if they have the
// same scalar aliases as an unrelated plain record.
function assertion({args,context,types},{name,base,paths}) {
  requireThat(paths.length && new Set(paths.map(k=>pathOf(k).join("."))).size===paths.length,
    "Missing or ambiguous launch fields for "+name);
  for (const path of paths) {
    const keys = pathOf(path);
    const role = Object.hasOwn(context,keys[0]) ? "start" : "init";
    requireThat(path.startsWith(role+".") && keys.length,"Unknown launch field "+path);
    let schema = ["record",args];
    for (const key of keys) {
      while (typeof schema==="string" && Object.hasOwn(types,schema)) schema = types[schema];
      requireThat(schema?.[0]==="record" && Object.hasOwn(schema[1],key),"Dependent launch field "+path);
      schema = schema[1][key];
    }
    requireThat(schema===name,"Different launch type at "+path);
  }
  let alias, type = name;
  while (typeof type==="string" && Object.hasOwn(types,type)) {
    const decl = types[type];
    if (decl[0]==="refined") {
      alias ??= type;
      type = decl[1];
    } else type = decl;
  }
  requireThat(type===base,"Different launch base for "+name);
  return alias;
}

function replay(p,machine,plan,report) {
  // A real, independently valid tuple is essential. In particular an
  // empty sibling type cannot make a nonempty range a valid launch input.
  const integers = report.rows.flatMap(r=>r.intervals?.flat()??[]);
  const hints = {integers:[...integers,...p.hints.integers],strings:[...plan.strings,...p.hints.strings]};
  const [seed] = examples({...p,hints,onSampleTrap(){report.explored.sampleTraps++;}},["record",p.layout.args],1);
  requireThat(seed,"No complete validated launch example");
  mismatch(validate(()=>machine.protocol.arguments(structuredClone(seed))).accepted,
    "Generated argument validator refused a valid launch example");
  report.example = seed;
  for (const row of report.rows) {
    if (!row.proof) continue;
    row.replays = row.paths.map(path=>{
      const parts = pathOf(path), key = parts.pop();
      const results = row.boundaries.map(({value,accepted})=>{
        const args = structuredClone(seed);
        const record = parts.reduce((v,k)=>v[k],args);
        requireThat(Object.hasOwn(record,key),"Missing launch argument "+path);
        record[key] = value;
        const result = validate(()=>machine.protocol.arguments(args));
        mismatch(result.accepted===accepted,"Launch validation differs at "+path+" = "+value);
        return {value,...result};
      });
      return {path,results};
    });
    row.status = "proved";
  }
}

export async function launchIntervals(compiler,file,digest,out) {
  const report = {status:"unverified",rows:[],limits,explored:{calls:0,sampleTraps:0},
    scope:"Exact integer sets admitted by selected launch argument validators, with other arguments valid. A failed predicate evaluation denies admission.",
    assumptions:"Trusts the checked scalar lowering, Z3 and generated protocol. No guarantee of initialization, enforcement or commit."};
  try {
    const plan = projection(compiler,file,digest);
    if (!plan.checks.length) return;
    report.digest = plan.digest;
    const {p,fresh,machine} = await validationBuild(compiler,file,plan.digest);
    report.program = p.info;
    const run = intervalSolver(report.explored);
    for (const [i,q] of plan.checks.entries()) {
      const {name,base,paths} = q;
      const alias = assertion(p.layout,q);
      if (!alias) continue;
      const row = {name,base,paths,assertion:alias,status:"open"};
      report.rows.push(row);
      try {
        requireThat(q.smt,q.reason ?? "Missing launch predicate");
        requireThat(report.rows.length<=limits.types,"Too many launch types");
        const {script,intervals,proof} = proveIntervals(run,"; Launch validation for "+plan.digest+"\n"+q.smt);
        const boundaries = checkType(fresh.bindings,alias,intervals);
        if (out) {
          proof.file = "launch-intervals-"+(i+1)+".smt2";
          writeFileSync(join(out,proof.file),script,{flag:"wx"});
        }
        Object.assign(row,{intervals,proof,boundaries});
      } catch (e) {
        if (e instanceof RequestMismatch) throw e;
        row.reason = e.message.slice(0,180);
      }
    }
    if (!report.rows.length) return;
    if (report.rows.some(row=>row.proof)) replay(p,machine,plan,report);
    report.status = "analyzed";
    report.evidence = stamp(report);
  } catch (e) {
    if (e instanceof RequestMismatch) report.status = "disagreement";
    report.error = e.message.slice(0,180);
    for (const row of report.rows) row.status = "open";
  }
  return report;
}

export function allowed(intervals) {
  const [[a,b]] = intervals;
  if (intervals.length===1) {
    if (a===b) return "only "+a;
    const min = a===Number.MIN_SAFE_INTEGER, max = b===Number.MAX_SAFE_INTEGER;
    if (min && max) return "all safe integers";
    if (min || max) return "exactly the safe integers "+(min ? "≤ "+b : "≥ "+a);
  }
  return "exactly the integers "+intervals.map(([a,b])=>a===b ? String(a) : a+" through "+b).join(" or ");
}

export function launchIntervalLines({launchIntervals:r,currentInduction:f,currentExecutions:x},short=false) {
  if (!r?.digest || r.status!=="analyzed" || f?.digest!==r.digest || ["contradicted","disagreement"].includes(f.status) ||
      x && (x.status!=="sampled" || x.program?.digest!==r.digest) ||
      r.program?.digest!==r.digest || r.evidence!==stamp(r)) return [];
  const lines = [];
  for (const row of r.rows) {
    if (row.status!=="proved") continue;
    const names = row.paths.map(k=>k.slice(k.indexOf(".")+1));
    const verb = names.length===1 ? " accepts " : " each accept ";
    const line = "Launch validation · "+names.join(", ")+verb+allowed(row.intervals)+".";
    if (!short || line.length<=126) lines.push(line);
  }
  return lines;
}

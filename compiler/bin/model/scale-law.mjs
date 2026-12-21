// Two outgoing integers may be a common rescaling of two input values.
// Executions suggest the pairing and parameters. Only the projection of
// the entire handler can certify them, independently of those executions.
import { isolated } from "../core/solver.mjs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { enforcedProgram } from "./compare-rules.mjs";
import { commitStep,decision } from "./guided-replay.mjs";
import { and,numeric } from "./induction-logic.mjs";
import { inductionPlan } from "./induction.mjs";
import { hash,requireThat,same,wireKey } from "./load.mjs";
import { dependencies } from "./numeric-thresholds.mjs";
import { checkCommands,RequestMismatch } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { inputsFor,valid } from "./source-inputs.mjs";
import { solve } from "./source-prefix.mjs";
import { program } from "./upgrade-store.mjs";

const bounds = {groups:3,flags:2,constants:12,bytes:8<<20};
const at = (value,path)=>path.split(".").slice(1).reduce((v,k)=>v?.[wireKey(k)],value);
const pair = (value,keys)=>keys.map(k=>at(value,k));
const keys = (fields,test)=>fields.filter(([k,t])=>!k.includes("#") && test(t)).map(([k])=>k);

function* jobs(plan) {
  if (!plan.smt.includes("(div ")) return;
  const used = dependencies(plan.smt);
  for (const h of plan.handlers) {
    if (!h.event || h.routes.length!==1 || h.routes[0].when!=="true") continue;
    const [s,...others] = h.routes[0].sends;
    if (!s || others.length || !["read","write"].includes(s.kind) || s.when!=="true") continue;
    const fields = keys(Object.entries(s.shape),numeric);
    if (fields.length!==2 || !fields.every(k=>s.fields[k])) continue;
    const vars = used(h,fields.map(k=>s.fields[k]));
    const input = keys(vars,numeric), flags = keys(vars,t=>t==="Bool");
    if (input.length!==2 || !input.every(k=>k.startsWith("input."))) continue;
    yield {h,s,flags,row:{state:h.from,event:h.event,operation:s.operation,line:s.line,input,fields,status:"open"}};
  }
}

// Try real starts and a direct caller input or reply. In particular,
// nothing is injected into a saved state to make an example possible.
function probes(p,{row,flags},sizes,gaps) {
  const samples = [], cases = [];
  for (let mask=0;mask<2**flags.length;mask++) {
    const settings = Object.fromEntries(flags.map((k,i)=>[k,!!(mask & (1<<i))]));
    const fields = {now:0,...settings};
    const init = inputsFor(p,{fields},undefined,gaps).find(x=>valid(p,x));
    requireThat(init,"No valid start");
    const start = decision(p,undefined,init);
    requireThat(start.frame?.state.tag===row.state,"No direct start");
    function observe(values,kind) {
      const data = {...fields,[row.input[0]]:values[0],[row.input[1]]:values[1]};
      const input = inputsFor(p,{fields:data,event:row.event},start.frame,gaps).find(x=>valid(p,x));
      if (!input) return;
      const next = decision(p,start.frame,input);
      const commands = next.queued.flat();
      requireThat(next.steps.length===1 && !next.steps[0].ignored && !next.steps[0].deferred &&
        commands.length===1 && commands[0].kind===row.operation,"No single matching request");
      const output = pair(commands[0].payload,row.fields);
      if (kind) samples.push({kind,settings,init,start,input,next});
      return output;
    }
    let limit;
    for (const n of sizes) {
      const out = observe([n,n]);
      if (out && out[0]===out[1] && out[0]<n) { limit=out[0]; break; }
    }
    requireThat(Number.isSafeInteger(2*limit+1) && limit>=3,"No supported limit");
    const order = observe([1,2],"below");
    const swap = same(order,[2,1]);
    requireThat(swap || same(order,[1,2]),"No consistent pairing");
    // A fraction below one half exposes any lower clamp. A half tie
    // at or above that clamp then distinguishes the rounding modes.
    const minimum = observe([1,2*limit+1],"minimum")?.[Number(swap)];
    requireThat(Number.isSafeInteger(minimum) && minimum>=0 && minimum<limit,"No supported minimum");
    const whole = Math.max(1,minimum);
    const tie = observe([2*limit,2*whole+1],"half")?.[Number(!swap)];
    requireThat(tie===whole || tie===whole+1,"Unknown rounding");
    requireThat(observe([limit-1,limit],"boundary"),"Missing boundary example");
    cases.push({settings,swap,limit,minimum,rounding:tie===whole ? "down" : "nearest-ties-up"});
  }
  const [first] = cases;
  // The default pairing may itself reverse the declaration order.
  if (first.swap) row.input.reverse();
  for (const k of ["limit","swap","rounding","minimum"]) {
    if (cases.every(x=>x[k]===first[k])) {
      if (k!=="swap") row[k]=first[k];
      continue;
    }
    const flag = flags.find(f=>{
      const on = cases.find(x=>x.settings[f]);
      return cases.every(x=>x[k]===(x.settings[f] ? on : first)[k]);
    });
    requireThat(flag && ["swap","limit"].includes(k),"No single selector for "+k);
    if (k==="swap") row.swap=flag;
    else row.limit={flag,yes:cases.find(x=>x.settings[flag]).limit,no:first.limit};
  }
  return samples;
}

// Specify the rounding interval using only products and comparisons.
// For rounding down, y*m <= x*limit < (y+1)*m. For nearest with ties
// up, (2y-1)*m <= 2*x*limit < (2y+1)*m. Clamping removes only
// the lower inequality for that output. No Gamma division in the claim.
function interval(x,y,{rounding,minimum}) {
  const nearest = rounding==="nearest-ties-up";
  const n = "(* "+x+" cap"+(nearest ? " 2" : "")+")";
  const q = nearest ? "(* 2 "+y+")" : y;
  const lo = nearest ? "(- "+q+" 1)" : q;
  return and(["(<= "+minimum+" "+y+" cap)","(or (= "+y+" "+minimum+") (<= (* "+lo+" largest) "+n+"))",
    "(< "+n+" (* (+ "+q+" 1) largest))"]);
}

function certify(plan,{h,s,row},samples) {
  const {limit,swap} = row;
  const [x,y] = row.input.map(k=>h.vars[k]), [a,b] = row.fields.map(k=>s.fields[k]);
  const choose = (k,u,v)=>"(ite "+h.vars[k]+" "+u+" "+v+")";
  const define = (name,term)=>"(define-fun "+name+" () Int "+term+")\n";
  const resized = and([interval("first",a,row),interval("second",b,row),
    "(or (= "+a+" cap) (= "+b+" cap))"]);
  const safe = h.sites.map(t=>"(=> "+t.when+" "+t.safe+")");
  const rule = and(["(> "+x+" 0)","(> "+y+" 0)",
    "(ite (<= largest cap) (and (= "+a+" first) (= "+b+" second)) "+resized+")",...safe]);
  let script = "; "+row.state+" on "+row.event+" -> "+row.operation+" L"+row.line+"\n"+
    Object.entries({...h.vars,...s.fields})
    .map(([k,v])=>"; "+k+" = "+v+"\n").join("")+plan.smt+
    define("cap",limit.flag ? choose(limit.flag,limit.yes,limit.no) : limit)+
    define("first",swap ? choose(swap,y,x) : x)+define("second",swap ? choose(swap,x,y) : y)+
    define("largest","(ite (>= "+x+" "+y+") "+x+" "+y+")")+
    "(assert "+and([h.domain,h.valid])+")\n";
  const expected = [];
  for (const {kind,settings,input} of samples) {
    const values = {...settings,...Object.fromEntries(row.input.map(k=>[k,at(input.event.payload,k)]))};
    const test = and(Object.entries(values).map(([k,v])=>"(= "+h.vars[k]+" "+v+")"));
    script += "; "+kind+"\n" + isolated(test);
    expected.push("sat");
  }
  script += "; Any exception, including a failed projected evaluation?\n(assert (not "+rule+"))\n(check-sat)\n";
  expected.push("unsat");
  requireThat(solve(script,bounds)===expected.join("\n"),"Could not certify scaling across the handler domain");
  return {script,expected};
}

// Check the proposed rule once more on the wire with exact integer
// quotient and remainder. The fresh build and SQLite keep all guards.
async function replay(fresh,row,{kind,settings,init,start,input,next}) {
  return scriptedRun(fresh,async run=>{
    const expected = [];
    await commitStep(run,{input:init,...start});
    checkCommands(run,expected,start);
    await commitStep(run,{input,...next});
    requireThat(!(await run.pumpAt(input.atMs)).length,"Another step intervened before dispatch");
    const rows = checkCommands(run,expected,next);
    const request = rows.find(c=>c.attemptId===next.queued[0][0].attemptId);
    requireThat(run.calls.some(c=>c.attemptId===request.attemptId),"Missing adapter example");
    const actual = pair(request.payload,row.fields);
    const context = run.store.getContext("sample");
    const values = pair(input.event.payload,row.input);
    const flag = k=>at(k.startsWith("start.") ? context : input.event.payload,k);
    const cap = row.limit.flag ? (flag(row.limit.flag) ? row.limit.yes : row.limit.no) : row.limit;
    const largest = BigInt(Math.max(...values));
    const scaled = values.map(x=>{
      if (largest<=cap) return x;
      const n = BigInt(x)*BigInt(cap);
      const up = row.rounding==="nearest-ties-up" && 2n*(n%largest)>=largest;
      return Math.max(row.minimum,Number(n/largest)+Number(up));
    });
    if (row.swap && flag(row.swap)) scaled.reverse();
    if (!same(scaled,actual) || !Object.entries(settings).every(([k,v])=>flag(k)===v))
      throw new RequestMismatch("SQLite disagrees with the scaling rule or its test inputs");
    return {kind,settings,values,actual,init,event:input.event,request};
  });
}

export async function scaleLaws(compiler,file,digest,out) {
  const gaps = new Set(), rows = [];
  const report = {status:"analyzed",bounds,rows,
    scope:"If this handler queues the request, the indicated fields obey the rule. "+
      "Projected evaluations checked on validated inputs.",
    limits:"One unconditional request and two positive integer inputs. Trusts scalar projection and Z3. "+
      "Guards can restrict admission. SQLite adapters are simulated. No guarantee of delivery or intended policy."};
  try {
    const plan = inductionPlan(compiler,file,digest);
    report.digest=plan.digest;
    requireThat(plan.smt.length<=bounds.bytes,"Scaling header too large");
    const candidates = [...jobs(plan)];
    if (!candidates.length) return;
    if (candidates.length>bounds.groups) gaps.add("scaling groups");
    const p = await enforcedProgram(compiler,file);
    requireThat(p.info.digest===plan.digest,"Program changed before scaling analysis");
    const fresh = await program(compiler,file,p);
    const sizes = [...new Set(plan.constants.filter(n=>n>2).toSorted((a,b)=>b-a).slice(0,bounds.constants)
      .flatMap(n=>[n,n-1,2*n+1]).filter(Number.isSafeInteger))];
    for (const [i,job] of candidates.slice(0,bounds.groups).entries()) {
      const {h,row,flags} = job;
      rows.push(row);
      try {
        requireThat(!plan.gaps.length && !p.machine.local && !p.machine.keyedReplies?.has(h.event) &&
          h.ambient && !h.ambient.bind && !h.ambient.cancel && h.sites.every(t=>t.safe && !t.text) &&
          plan.handlers.filter(g=>g.from===h.from && g.event===h.event).length===1 &&
          flags.length<=bounds.flags && flags.every(k=>/^(start|input)\./.test(k)),"Unsupported scaling handler");
        const samples = probes(p,job,sizes,gaps);
        const {script,expected} = certify(plan,job,samples);
        row.examples=[];
        for (const sample of samples) row.examples.push(await replay(fresh,row,sample));
        row.proof={digest:hash(script),expected};
        if (out) {
          row.proof.file="scale-"+i+".smt2";
          writeFileSync(join(out,row.proof.file),script,{flag:"wx"});
        }
        row.status="proved";
      } catch (e) {
        if (e instanceof RequestMismatch) throw e;
        row.reason=e.message.slice(0,180);
      }
    }
  } catch (e) {
    report.status=e instanceof RequestMismatch ? "disagreement" : "unverified";
    report.error=e.message.slice(0,180);
    for (const r of rows) r.status="open";
  }
  return {...report,gaps:[...gaps]};
}

function message({event,state,operation,input,fields,limit,swap,rounding,minimum}) {
  const cap = limit.flag ? limit.yes+" if "+limit.flag+", otherwise "+limit.no : limit;
  const mode = rounding==="down" ? "down" : "to nearest (ties up)";
  return [event+" in "+state+" → "+operation+" · "+fields.map(k=>k.slice(5)).join(", "),
    "  Take "+input.join(", ")+(swap ? ". Swap if "+swap : "")+". Limit "+cap+".",
    "  Only above the limit, scale both so the larger reaches it. Round "+mode+" with a minimum of "+minimum+"."];
}

export function scaleShort(report) {
  if (report?.status==="disagreement") return ["SQLite and scaling analysis disagree. "+report.error];
  if (report?.status!=="analyzed") return [];
  return report.rows.filter(r=>r.status==="proved").slice(0,1).flatMap(message);
}

export function scaleFull(report) {
  if (!report || report.status==="disagreement") return scaleShort(report);
  if (report.status!=="analyzed") return ["Scaling check unavailable. "+report.error];
  return report.rows.flatMap(r=>{
    if (r.status!=="proved") return ["Scaling unconfirmed at "+r.event+" (L"+r.line+"). "+r.reason];
    const ex = r.examples.find(e=>e.kind==="half" && Object.values(e.settings).every(Boolean));
    return [...message(r),"  SQLite · "+ex.values.join(", ")+" → "+ex.actual.join(", ")+
      (Object.keys(ex.settings).length ? " with "+Object.keys(ex.settings).join(" and ")+" true." : ".")];
  });
}

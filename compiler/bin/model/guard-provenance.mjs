// Which narrowed guards must still accept every command the previous
// program could have issued? An equation must hold at *all* sends on
// that route. An omitted equation leaves the field unconstrained.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inductionPlan } from "./induction.mjs";
import { queueCertificate } from "./guard-queue.mjs";
import { hash, requireThat, same, wireKey } from "./load.mjs";
import { model } from "./solver-values.mjs";

const wire = name=>name.split(".").slice(1).map(wireKey).join(".");
const primitive = t=>t==="String" ? "string" : t==="Bool" ? "boolean" :
  ["Int","Nat","Duration","Instant","AttemptId"].includes(t) ? "number" : undefined;

function invoke(cmd,args,input) {
  const p = spawnSync(cmd,args,{ input, encoding:"utf8", timeout:input ? 3000 : 15000, maxBuffer:16<<20 });
  if (p.error) throw p.error;
  requireThat(p.status===0 && !p.stderr.trim(),p.stderr.trim() || cmd+" failed");
  return p.stdout.trim();
}

// Evaluate in the guard query's namespace, never by equating literal
// indices or argument positions across two different compiler queries.
function formula(term,type,env,conditions,joined) {
  const [op,a,b] = term;
  if (op==="arg") {
    const key = term.slice(1).join(".");
    const v = env.inputs.get("context."+key);
    if (v?.type===type && env.context.get(key)===type) return v.id;
    return; // init-only argument, absent from immutable context
  }
  if (op==="lit" && type==="string" && typeof a==="string") {
    if (!env.strings.includes(a)) env.strings.push(a);
    return String(env.strings.indexOf(a));
  }
  if (op==="bool" && type==="boolean" && typeof a==="boolean") return String(a);
  if (op==="int" && type==="number" && Number.isSafeInteger(a)) return a<0 ? "(- "+(-a)+")" : String(a);
  if (!["+","-","*","/"].includes(op) || !Array.isArray(a) || !Array.isArray(b)) return;
  const x = formula(a,type,env,conditions,joined), y = formula(b,type,env,conditions,joined);
  if (!x || !y) return;
  if (type==="string" && op==="+" && joined) {
    // This exact tree already returned on the old send. This does not
    // imply that a regrouped expression or a new append can succeed.
    conditions.push("(fitsText "+x+" "+y+")");
    return "(appendText "+x+" "+y+")";
  }
  if (type!=="number") return;
  // A successful integer calculation agrees with unbounded arithmetic.
  // On zero divisors and overflow we deliberately allow extra models.
  if (op==="/") return "(let ((n "+x+") (d "+y+")) (let ((v (div (abs n) (abs d)))) "+
    "(ite (= (< n 0) (< d 0)) v (- v))))";
  return "("+op+" "+x+" "+y+")";
}

export function guardEquations(plan,{operation,readonly,query}) {
  const sites = plan.handlers.flatMap(h=>h.routes.flatMap(r=>r.sends)).filter(s=>s.operation===operation);
  requireThat(sites.length && sites.every(s=>s.kind===(readonly ? "read" : "write") && same(s.shape,sites[0].shape)),
    "Missing or inconsistent old sends");
  const lines = [...new Set(sites.map(s=>s.line))].sort((a,b)=>a-b);
  const inputs = new Map(query.variables.map(v=>[v.field,v]));
  requireThat(inputs.size===query.variables.length && query.variables.every((v,i)=>v.id==="x"+i),
    "Unexpected guard variables");
  const context = new Map(Object.entries(plan.context).map(([k,t])=>[wire(k),primitive(t)]));
  const env = {inputs,context,strings:[...query.strings]};
  const fields = [], assertions = [];
  for (const [k,t] of Object.entries(sites[0].shape)) {
    const field = wire(k), target = inputs.get("request."+field);
    if (!target || target.type!==primitive(t)) continue;
    const terms = plan.exchangeTerms.all.filter(f=>f.name===operation+"."+field);
    if (terms.length!==1 || !lines.every(n=>terms[0].lines.includes(n))) continue;
    const {term,joined} = terms[0], conditions = [];
    const value = formula(term,target.type,env,conditions,joined && query.joins?.length);
    if (!value) continue;
    fields.push({field,term});
    assertions.push(...conditions,"(= "+target.id+" "+value+")");
  }
  return { lines,fields,assertions,strings:env.strings };
}

// Free append results need not correspond to an executable string.
// Try the old tree on these concrete arguments. This is a test input,
// never part of the universal query or evidence of an actual call.
function proposedText(term,values) {
  const [op,a,b]=term;
  if (op==="arg") return values["context."+term.slice(1).join(".")];
  if (op==="lit") return a;
  if (op!=="+") return;
  const x=proposedText(a,values), y=proposedText(b,values);
  if (typeof x==="string" && typeof y==="string" && x.length+y.length<=8192) return x+y;
}

function check(plan,target,dir,index,deadline) {
  const {operation,reply,query} = target;
  const row = {operation,reply,status:"open"};
  try {
    requireThat(query,target.reason ?? "Missing guard query");
    const {lines,fields,assertions,strings,assigned,header=""} = query.queue
      ? queueCertificate(plan,target) : guardEquations(plan,target);
    Object.assign(row,{lines,fields});
    if (assigned) row.assigned=assigned;
    else if (!fields.length) { row.reason="No common immutable expression at all old sends"; return row; }
    const script = "; "+operation+(reply ? "::"+reply : "")+" at lines "+lines.join(", ")+". "+JSON.stringify(fields)+"\n"+
      "; "+query.variables.map(v=>v.id+"="+v.field).join(" ")+"\n"+
      "; Text atoms "+JSON.stringify(strings)+"\n"+header+query.smt+
      assertions.map(s=>"(assert "+s+")\n").join("")+
      "(assert oldAccepts)\n(check-sat)\n(assert (not newAccepts))\n(check-sat)\n";
    requireThat(script.length<=(4<<20) && performance.now()<deadline,"Guard provenance budget exhausted");
    row.digest=hash(script);
    if (dir) {
      row.file="issued-"+(index+1)+".smt2";
      writeFileSync(join(dir,row.file),script,{flag:"wx"});
    }
    const answers=invoke("z3",["-in","-smt2","-T:2"],script).split(/\r?\n/);
    const questions=assigned ? ["initial","invariant","previous","lost"] : ["previous","lost"];
    requireThat(answers.length===questions.length && answers.every(x=>x==="sat"||x==="unsat"),"Incomplete solver result");
    row.answers=Object.fromEntries(questions.map((name,i)=>[name,answers[i]]));
    if (assigned && row.answers.initial!=="sat") row.reason="No initial Writer assignment";
    else if (assigned && row.answers.invariant!=="unsat") row.reason="The saved queue correspondence is not inductive";
    else if (row.answers.previous!=="sat") row.reason="Empty old domain under the equations";
    else if (row.answers.lost==="sat") {
      row.reason="The old equations still allow a rejected exchange";
      // A search hint only. Even a tuple matching every known equation
      // must pass both generated protocols and a real old history check.
      if (performance.now()<deadline) try {
        const ids=query.variables.map(v=>v.id).join(" ");
        const r=invoke("z3",["-in","-smt2","-T:2"],script+"(get-value ("+ids+"))\n").replaceAll("\r","");
        const prefix=answers.join("\n")+"\n";
        requireThat(r.startsWith(prefix),"Inconsistent proposal query");
        row.proposal=model({...query,strings},r.slice(prefix.length));
        for (const {field,term} of fields) if (term[0]==="+") {
          const value=proposedText(term,row.proposal);
          if (value!==undefined) row.proposal["request."+field]=value;
        }
      } catch (error) { row.proposalError=error.message; }
    }
    else row.status="preserved";
  } catch(error) { row.status="unverified"; row.reason=error.message; }
  return row;
}

export function priorReplyPlan(compiler,files) {
  return JSON.parse(invoke(compiler,["__prior-reply-plan",...files]));
}

export function calculationPlan(compiler,file) {
  return JSON.parse(invoke(compiler,["__calculation-plan",file]));
}

export function requestPlan(compiler,file) {
  return JSON.parse(invoke(compiler,["__request-plan",file]));
}

export function guardPlan(compiler,files) {
  return JSON.parse(invoke(compiler,["__guard-plan",...files]));
}

export function guardProvenance(compiler,files,admission,out) {
  if (admission?.status!=="loss") return;
  const report = {
    status:"unverified", checks:[],
    scope:"Only narrowed guards. Assume a fresh instance of the previous build issued the request and its context and body are unchanged. Reply checks require both builds to admit the request.",
    limits:"Trust old decisions, guard lowering and SQLite assignment, advance and cancellation of prior work on entry. A positive model need not be reachable. No claim about migrated or imported rows, handler behavior or actual service replies.",
  };
  try {
    requireThat(files.length===2,"Expected two Gamma sources");
    const raw=guardPlan(compiler,files);
    report.digests=[hash(raw.before),hash(raw.after)];
    requireThat(same(report.digests,admission.digests),"Build changed before provenance check");
    const plan=inductionPlan(compiler,files[0],report.digests[0],{exchange:true});
    const key=({operation,reply})=>[operation,reply];
    requireThat(same(raw.checks.map(key),admission.checks.map(key)),"Inconsistent admission targets");
    const dir=out && join(out,"guard-provenance");
    if (dir) mkdirSync(dir);
    report.solver=invoke("z3",["--version"]);
    const deadline=performance.now()+8000;
    for (const [i,row] of admission.checks.entries()) if (row.status==="loss")
      report.checks.push(check(plan,raw.checks[i],dir,i,deadline));
    requireThat(report.checks.length,"No narrowed exchange to check");
    report.status="analyzed";
  } catch(error) { report.error=error.message; }
  return report;
}

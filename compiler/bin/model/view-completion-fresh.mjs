// Refine an open literal comparison with actual assignments. Use only
// the induction projection and direct lexical copies in checked views.
// In particular the decision's view fields carry hints, never evidence here.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { admittedReplies } from "./admitted-replies.mjs";
import { inductionPlan } from "./induction.mjs";
import { and,or } from "./induction-logic.mjs";
import { hash,requireThat,same,wireKey } from "./load.mjs";
import { solve } from "./source-prefix.mjs";

const limits = { fields:8,paths:1024,literals:48,bytes:4<<20,ms:5000 };
const trial = x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";
const kind = {String:"string",Bool:"boolean"};

function readField(plan,projection,path) {
  const [version,field,suffix] = path.split(".");
  if (suffix) return;
  const copies = projection.viewCopies.filter(c=>c.view===version && c.variant===null &&
    same(c.to,field===undefined ? [] : [field]));
  if (!copies.length) return;
  const literal = projection.views[path], steps = new Map();
  let type;
  for (const state of plan.states) {
    const answer = literal[state.tag];
    const rows = copies.filter(c=>c.state===state.tag);
    if (typeof answer==="string" || typeof answer==="boolean") {
      if (rows.length) return;
      steps.set(state.tag,{answer,done:state.terminal});
      continue;
    }
    if (rows.length!==1) return;
    const k = ["saved",...rows[0].from].join(".");
    const next = state.shape[k];
    if (!Object.hasOwn(kind,next) || (type && type!==next)) return;
    steps.set(state.tag,{key:k,done:state.terminal});
    type=next;
  }
  if (!type || [...steps.values()].some(s=>!s.key && typeof s.answer!==kind[type])) return;
  return {path,steps,type};
}

// Compute *upper* bounds on each set of answers. A positive solver
// result does not demonstrate reachability. One cell represents all
// strings outside the literal table. It must stay in the comparison.
function classify({path,steps,type},plan,out,index) {
  const flag = type==="Bool";
  const strings = [...plan.strings];
  const encode = v=>{
    if (flag) return String(v);
    if (!strings.includes(v)) strings.push(v);
    return String(strings.indexOf(v));
  };
  const rows = [[],[]];
  for (const h of plan.handlers) for (const r of h.routes) {
    const {key,answer,done} = steps.get(r.to);
    const term = key ? r.updates[key] : encode(answer);
    // Losing one assignment can destroy the separation. Fail open.
    requireThat([h.domain,h.valid,r.when,term].every(t=>typeof t==="string" && t.length),"Missing write to "+r.to);
    rows[Number(done)].push(and([h.domain,h.valid,r.when,"(= shown "+term+")"]));
  }
  requireThat(rows.every(r=>r.length) && rows.flat().length<=limits.paths,"Missing or excessive routes");
  const values = flag ? [false,true] : strings;
  requireThat(values.length<=limits.literals,"Too many answer labels");
  const tests = values.map(v=>"(= shown "+encode(v)+")");
  if (!flag) tests.push("(not "+or(tests)+")");
  const prefix = plan.smt+"(declare-const shown "+(flag?"Bool":"Int")+")\n";
  const script = "; Unfinished then terminal. Test each label and the remaining strings.\n"+prefix+
    rows.map(group=>"(push 1)\n(assert "+or(group)+")\n"+tests.map(trial).join("")+"(pop 1)\n").join("");
  const answers = solve(script,limits,1700).split("\n");
  requireThat(answers.length===2*tests.length && answers.every(a=>a==="sat"||a==="unsat"),"Incomplete solver answers");
  const possible = [answers.slice(0,tests.length),answers.slice(tests.length)];
  const row = {path,status:"open",writes:rows.map(r=>r.length)};
  if (possible.some(a=>!a.includes("sat"))) return {...row,reason:"Missing side of comparison"};
  if (possible[0].some((a,i)=>a==="sat" && possible[1][i]==="sat"))
    return {...row,reason:"Possible overlap"};
  const sets = possible.map(a=>({values:values.filter((_,i)=>a[i]==="sat"),other:!flag && a.at(-1)==="sat"}));
  const proof = {digest:hash(script),expected:answers};
  if (out) {
    proof.file="view-completion-"+index+".smt2";
    writeFileSync(join(out,proof.file),script,{flag:"wx"});
  }
  return {...row,status:"separated",type,literals:values,unfinished:sets[0],terminal:sets[1],proof};
}

export function freshCompletion(compiler,file,p,projection,completion,out) {
  return separate(compiler,file,p,projection,completion,out,false);
}

export function guardedCompletion(compiler,file,p,projection,versions,out) {
  if (!versions.length || !p.layout.rules?.some(r=>r.reply)) return;
  const extra={versions:versions.map(version=>({version,status:"open"}))};
  const evidence=separate(compiler,file,p,projection,extra,out,true);
  if (!evidence) return;
  return {...evidence,versions:extra.versions};
}

function separate(compiler,file,p,projection,completion,out,guarded) {
  const open = completion?.versions.filter(v=>v.status==="open");
  if (!open?.length || !projection.viewCopies.length) return;
  const result = {limits,attempts:0,scope:"Successful reads after fresh writes. Both possible answer sets overapproximate "+
    "the checked assignments. No migration, imported state, assumption of reachability or external effect."};
  try {
    let plan = inductionPlan(compiler,file,p.info.digest);
    if (guarded) {
      const accepted=admittedReplies(compiler,file,plan,p);
      if (!accepted) return;
      plan=accepted.plan;
      result.replyRules=accepted.evidence;
      result.scope+=" Only after executable admission of each guarded reply.";
    }
    result.digest=plan.digest;
    requireThat(!plan.gaps.length,"Incomplete source projection");
    const states=p.layout.states[p.machine.version];
    requireThat(same(plan.states.map(s=>s.tag).sort(),Object.keys(states).sort()) &&
      plan.states.every(s=>p.machine.terminalTags.has(s.tag)===s.terminal),"Different source states");
    const until=performance.now()+limits.ms;
    for (const v of open) for (const path of Object.keys(projection.views)) {
      if (path.split(".")[0]!==v.version) continue;
      const field=readField(plan,projection,path);
      if (!field) continue;
      requireThat(result.attempts<limits.fields && performance.now()<until,"Answer comparison budget exhausted");
      try {
        const row=classify(field,plan,out,(guarded?"guarded-":"")+result.attempts++);
        (v.writes??=[]).push(row);
        if (row.status==="separated") break;
      } catch (error) { (v.writes??=[]).push({path,status:"open",reason:error.message.slice(0,160)}); }
    }
  } catch (error) { result.gap=error.message.slice(0,160); }
  return result;
}

export function checkFresh(v,views,done) {
  const row = v.writes?.find(r=>r.status==="separated");
  if (!row) return;
  const [version,...keys] = row.path.split(".");
  const actual = keys.reduce((v,k)=>v?.[wireKey(k)],views[version]);
  const set = done ? row.terminal : row.unfinished;
  if (typeof actual!==kind[row.type] || !(row.literals.includes(actual) ? set.values.includes(actual) : set.other))
    return {check:"fresh view completion",path:row.path,done,actual};
}

export function describeFresh(v,value,guarded=false) {
  const r = v.writes?.find(r=>r.status==="separated");
  if (!r) return;
  const showDone=r.unfinished.other || (!r.terminal.other && r.terminal.values.length<r.unfinished.values.length);
  const set=showDone?r.terminal:r.unfinished;
  const labels = set.values.map(value).join(" or ");
  const short = set.values.length<=4 && set.values.every(v=>JSON.stringify(v).length<=60);
  const scope=guarded?"With reply rules enabled on a fresh job, ":"  For a fresh job, ";
  if (short) return scope+r.path+(showDone?" means finished when it reads ":" means unfinished when it reads ")+labels+".";
  return scope+r.path+" distinguishes completion on a successful read.";
}

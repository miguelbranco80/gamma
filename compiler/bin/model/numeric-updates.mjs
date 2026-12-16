// One ordinary caller, one saved number. Guess a floor and ceiling by
// looking at *all* routes where the result exceeds or falls short of the
// proposed value. Then check the complete formula from scratch.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { inductionPlan } from "./induction.mjs";
import { and,or,numeric } from "./induction-logic.mjs";
import { hash,requireThat } from "./load.mjs";
import { dependencies } from "./numeric-thresholds.mjs";
import { prefixLimits,solve } from "./source-prefix.mjs";
import { replayUpdates } from "./update-run.mjs";

const bounds = {...prefixLimits,steps:5,perGoal:4,groups:6,routes:24,limits:24,stores:36};
const relation = (x,op,y)=>"("+op+" "+x+" "+y+")";
const test = t=>"(push 1)\n(assert "+t+")\n(check-sat)\n(pop 1)\n";
const sort = type=>numeric(type) ? "integer" : type;
const inRole = (key,role)=>key===role || key.startsWith(role+".");
const label = k=>typeof k==="number" ? k : k==="saved" ? "the stored number" : k.replace(/^saved\./,"");
const term = (h,k)=>typeof k==="string" ? h.vars[k] : k<0 ? "(- "+(-k)+")" : String(k);

function* questions(plan,gaps) {
  const uses = dependencies(plan.smt);
  let groups=0;
  for (const h of plan.handlers) {
    if (!plan.callers.includes(h.event) || h.event.includes("::") || plan.timers.some(t=>t.event===h.event) ||
        h.routes.some(r=>r.to!==h.from || r.sends.length) || !h.ambient || h.ambient.cancel || h.ambient.bind) continue;
    const fields = Object.entries(h.shape).filter(([,t])=>numeric(t) || ["Instant","Duration"].includes(t));
    const inputs = fields.filter(([k])=>inRole(k,"input")), saved = fields.filter(([k])=>inRole(k,"saved"));
    if (!inputs.length || !saved.length) continue;
    if (h.routes.length>bounds.routes) { gaps.add("update routes"); continue; }
    for (const [key,type] of saved) {
      if (h.routes.some(r=>!r.updates[key])) { gaps.add("missing "+key); continue; }
      const used = new Set(uses(h,h.routes.flatMap(r=>[r.when,r.updates[key]])).map(([k])=>k));
      const sole = inputs.length===1 && saved.length===1;
      if (!sole && h.routes.every(r=>r.updates[key]===h.vars[key])) continue;
      for (const [input,t] of inputs) {
        if (sort(t)!==sort(type) || !sole && !used.has(input)) continue;
        if (++groups>bounds.groups) { gaps.add("update groups"); return; }
        const other = fields.filter(([k,v])=>k!==key && used.has(k) && sort(v)===sort(type) &&
          (inRole(k,"saved") || inRole(k,"start"))).map(([k])=>k);
        const constants = plan.constants.filter(Number.isSafeInteger).flatMap(n=>[n,-n]);
        const limits = [...new Set([key,...other,...constants])].slice(0,bounds.limits);
        const entry = new Set(h.routes.map(r=>r.entered));
        const timer = plan.timers.find(t=>t.state===h.from);
        const row = {state:h.from,event:h.event,line:h.line,input,key,type,entry:entry.size===1 ? [...entry][0] : null,
          ...(timer && {timer:timer.event}),status:"open",examples:[]};
        yield {h,row,limits};
      }
    }
  }
}

function infer(plan,{h,row,limits}) {
  const x = h.vars[row.input], old = h.vars[row.key], domain = and([h.domain,h.valid]);
  const any = f=>or(h.routes.map(r=>and([r.when,f(r.updates[row.key])])));
  const probes = [">","<"].map(op=>[undefined,...limits].map(k=>and([domain,
    any(value=>and([relation(value,op,x),k===undefined ? "true" : relation(value,"distinct",term(h,k))]))])));
  const answers = solve(plan.smt+probes.flat().map(test).join(""),bounds).split("\n");
  requireThat(answers.length===probes.flat().length && answers.every(v=>["sat","unsat"].includes(v)),
    "Incomplete update search");
  const [low,high] = probes.map(ps=>{
    const i = answers.splice(0,ps.length).indexOf("unsat");
    requireThat(i>=0,"No supported bound");
    return i===0 ? undefined : limits[i-1];
  });
  const lo = low!==undefined && term(h,low), hi = high!==undefined && term(h,high);
  const kind = !lo && !hi ? "replace" : low===row.key && high===row.key ? "keep" :
    low===row.key && !hi ? "increase" : high===row.key && !lo ? "decrease" : "clamp";
  const conditions = [["lower","<"],["equal","="],["higher",">"]].map(([name,op])=>
    ({name,goal:relation(x,op,old)}));
  if (kind==="clamp") {
    const inside = [relation(x,"distinct",old)];
    if (lo) { conditions.push({name:"floor",goal:relation(x,"<",lo)}); inside.push(relation(x,">",lo)); }
    if (hi) { conditions.push({name:"ceiling",goal:relation(x,">",hi)}); inside.push(relation(x,"<",hi)); }
    conditions.push({name:"inside",goal:and(inside)});
  }
  const lower = lo ? "(ite (< "+x+" "+lo+") "+lo+" "+x+")" : x;
  const expected = hi ? "(ite (> "+x+" "+hi+") "+hi+" "+lower+")" : lower;
  // An unmodeled calculation is a possible failure. A reentry's timer
  // can overflow near the clock limit, so the law is conditional on commit.
  const bad = h.sites.filter(s=>s.kind!=="timer").map(s=>and([s.when,
    s.safe && !s.text ? "(not "+s.safe+")" : "true"]));
  const failure = and([domain,or([...bad,"(not "+any(()=>"true")+")",
    lo && hi ? relation(lo,">",hi) : "false",any(v=>relation(v,"distinct",expected))])]);
  const tests = [...conditions.map(c=>and([domain,c.goal])),failure];
  return {h,row,kind,low,high,conditions,tests};
}

function certify(plan,checks,result,out) {
  let script = plan.smt;
  const expected = [];
  for (const q of checks) {
    const {h,row,conditions,tests} = q;
    q.index = expected.length;
    script += "; "+h.from+" on "+h.event+" at L"+h.line+" "+row.input+" -> "+row.key+"\n"+
      Object.entries(h.vars).map(([k,v])=>"; "+v+" = "+k+"\n").join("")+
      tests.map((x,i)=>"; "+(conditions[i]?.name??"exception to update")+"\n"+test(x)).join("");
    requireThat(script.length<=bounds.bytes,"Update certificate too large");
    expected.push(...conditions.map(()=>"sat"),"unsat");
  }
  const actual = solve(script,bounds).split("\n");
  requireThat(actual.length===expected.length && actual.every(x=>["sat","unsat","unknown"].includes(x)),
    "Incomplete update checks");
  const proof = {digest:hash(script),expected:actual};
  if (out) {
    proof.file="numeric-updates.smt2";
    writeFileSync(join(out,proof.file),script,{flag:"wx"});
  }
  result.proof = proof;
  return checks.filter(({row,kind,low,high,conditions,tests,index})=>{
    row.check=index;
    if (!tests.every((_,i)=>expected[index+i]===actual[index+i])) {
      row.reason="A case or the full update formula could not be verified";
      return false;
    }
    Object.assign(row,{kind,low,high,status:"conditional",cases:conditions.map(c=>c.name)});
    return true;
  });
}

export async function numericUpdates(compiler,file,digest,out) {
  const gaps = new Set(), checks = [];
  const result = {status:"unverified",rows:[],bounds,explored:{paths:0,satisfiable:0,assignments:0,stores:0},
    scope:"The indicated saved field immediately after a successful caller decision in this state. All projected inputs and prior data. Same state tag, no new sends. A reentry replaces an active relative timer.",
    limits:"Trusts the compiler, Z3 and runtime timer rule. No claim that every call commits, that other fields stay fixed, or about replayed inputs, delivery or intent. SQLite histories use fresh starts and simulated adapters."};
  try {
    const plan = inductionPlan(compiler,file,digest);
    result.digest = plan.digest;
    for (const q of questions(plan,gaps)) {
      result.rows.push(q.row);
      try { checks.push(infer(plan,q)); }
      catch (e) { q.row.reason=e.message.slice(0,180); }
    }
    if (!result.rows.length) return;
    const proved = checks.length ? certify(plan,checks,result,out) : [];
    if (proved.length) await replayUpdates(compiler,file,plan,proved,result,gaps);
    result.status = result.disagreement ? "disagreement" : "analyzed";
  } catch (e) { result.error=e.message.slice(0,180); }
  return {...result,gaps:[...gaps]};
}

function message(row) {
  const x = row.input.replace(/^input/,row.event), y = label(row.key);
  const edge = x=>typeof x==="string" && inRole(x,"saved") ? "the prior "+label(x) : label(x);
  const bounds = [row.low!==undefined && "a floor of "+edge(row.low),
    row.high!==undefined && "a ceiling of "+edge(row.high)].filter(Boolean).join(" and ");
  const effect = {
    replace:y+" takes "+x+" on both increases and decreases",
    keep:x+" leaves "+y+" unchanged",
    decrease:y+" takes "+x+" only when lower. Higher values leave "+y+" unchanged",
    increase:y+" takes "+x+" only when higher. Lower values leave "+y+" unchanged",
    clamp:y+" takes "+x+" with "+bounds,
  };
  const timer = !row.timer || row.entry===null ? "" : row.entry ? " An active "+row.timer+" timer restarts even for the same value." :
    " The active "+row.timer+" timer keeps its deadline.";
  return "On commit in "+row.state+", "+effect[row.kind]+"."+timer;
}

function proved(result) {
  const rank = r=>r.kind!=="replace" ? 0 : r.entry && r.timer ? 1 : 2;
  return result.rows.filter(r=>r.status==="proved").sort((a,b)=>rank(a)-rank(b));
}

export function updateShort(result) {
  if (result?.status==="disagreement") return ["SQLite and the numeric update check disagree. "+result.disagreement];
  if (result?.status!=="analyzed") return [];
  const [r] = proved(result);
  if (!r) return [];
  if (!r.timer || r.entry===null) return [message(r)];
  const action = r.kind==="replace" ? "accepts increases and decreases" :
    r.kind==="decrease" ? "can decrease but cannot increase" : r.kind==="increase" ? "can increase but cannot decrease" :
    r.kind==="keep" ? "stays unchanged" : null;
  if (!action) return [message(r)];
  const alarm = r.entry ? r.timer+" restarts even for the same value." : r.timer+" keeps its deadline.";
  const lines = [r.event+" in "+r.state+" · On commit, "+label(r.key)+" "+action+". "+alarm];
  const example = r.examples.find(x=>x.name==="equal" && x.timer && x.cancelled.length);
  if (example) lines.push("Same value at "+example.atMs+"ms · due time "+example.timer.before.dueAtMs+
    " → "+example.timer.after.dueAtMs+"ms. Cancelled "+example.cancelled.length+" pending requests.");
  return lines;
}

export function updateFull(result) {
  if (result?.status!=="analyzed") return updateShort(result);
  return proved(result).flatMap(row=>{
    const cases = row.examples.filter(x=>x.name!=="equal").map(x=>
      x.before+" with "+x.proposed+" → "+x.after);
    const alarm = row.examples.find(x=>x.name==="equal" && x.timer && x.timer.before.timerId!==x.timer.after.timerId);
    const extra = alarm ? "  Equal value at "+alarm.atMs+" ms · "+row.timer+" due "+alarm.timer.before.dueAtMs+
      " → "+alarm.timer.after.dueAtMs+" ms. "+alarm.cancelled.length+" pending requests cancelled." : "";
    return [message(row),"  SQLite · "+cases.join(", ")+".",extra].filter(Boolean);
  });
}

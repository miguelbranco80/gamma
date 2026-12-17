// One current schema and one managed instance. Terminal entry retires
// prior work. Later deliveries encounter the store's terminal guard
// before running a handler. A whole read is a function of the state alone.
import {enforcedProgram} from "./compare-rules.mjs";
import {reopenFinals} from "./final-read-run.mjs";
import {inductionPlan} from "./induction.mjs";
import {compile,hash,requireThat,same} from "./load.mjs";
import {checkedAnswers} from "./read-answers.mjs";
import {readAnswer} from "./read-formula.mjs";
import {readDispatch} from "./read-safety.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {replyInventory} from "./reply-inventory.mjs";

const seal=({evidence,...data})=>hash(JSON.stringify(data));
const source=f=>Function.prototype.toString.call(f);
const sorted=xs=>[...xs].sort();

// Check the entire switch tail in a normal build as well as the
// executable probe. The store usually returns before this fallback.
export function terminalRule(plan,p,fresh) {
  const {machine:m}=fresh, tags=[...m.terminalTags];
  replyInventory(plan,p);
  requireThat(!m.local && !p.machine.local && plan.digest===fresh.info.digest && m.name===p.machine.name &&
    m.version===p.machine.version && same(m.source,p.machine.source) && same(m.inputs,p.machine.inputs) &&
    same(m.terminalTags,p.machine.terminalTags) && source(m.step)===source(p.machine.step),
    "Changed generated machine or local queue");
  const lines=source(m.step).split("\n").map(s=>s.trim());
  const tail=[...tags.map(t=>'case "'+t+'":'),
    "return { nextState: state, entered: false, emits: [], outboxCmds: [], cancelledAttempts: [], timers: [] };","}","}"];
  requireThat(tags.length && same(lines.slice(-tail.length),tail),"Unrecognized terminal decision");
  const expected=[[null,null,m.source.init]];
  for (const [tag,block] of Object.entries(m.source.states))
    for (const [event,line] of Object.entries(block.on)) expected.push([tag,event,line]);
  const actual=plan.handlers.map(h=>[h.from,h.event,h.line]);
  requireThat(same(sorted(expected.map(x=>JSON.stringify(x))),sorted(actual.map(x=>JSON.stringify(x)))) &&
    plan.timers.every(t=>Object.hasOwn(m.source.states,t.state)),"Incomplete handler or timer inventory");
  const entries=[];
  for (const h of plan.handlers) for (const r of h.routes) {
    if (!m.terminalTags.has(r.to)) continue;
    requireThat(r.entered && !r.sends.length && !r.localReplies.length,"Outstanding work on terminal exit");
    entries.push({from:h.from,event:h.event,to:r.to,line:r.line});
  }
  return {terminal:sorted(tags),entries,dispatch:hash(source(m.step))};
}

// This optional public test is intentionally narrower than the claim
// about an already terminal instance. Never infer completion from a
// tag's spelling, a sample, or a label shared with a live arm.
function visible({view,arms},terminal) {
  function literals(x,path,values=new Map()) {
    if (Object.hasOwn(x,"literal")) values.set(path,[x.literal]);
    if (x.tag) {
      values.set(path+".tag",[x.tag]);
      if (x.payload) literals(x.payload,path+".value",values);
    }
    for (const f of x.record??[]) literals(f.value,path+"."+f.name,values);
    // A match in the view can give a live state several labels. Keep
    // the field only if every arm supplies a complete set of literals.
    // Combining alternatives by field makes no claim about correlations.
    if (x.cases?.length) {
      const branches=x.cases.map(c=>literals(c.value,path));
      for (const key of branches[0].keys()) if (branches.every(b=>b.has(key)))
        values.set(key,[...new Set(branches.flatMap(b=>b.get(key)))]);
    }
    return values;
  }
  const rows=arms.map(a=>({done:terminal.includes(a.state),values:literals(a.evidence.formula,view)}));
  if (rows.every(r=>r.done)) return {status:"always"};
  for (const field of rows[0].values.keys()) {
    if (!rows.every(r=>r.values.has(field))) continue;
    const labels=flag=>[...new Set(rows.filter(r=>r.done===flag).flatMap(r=>r.values.get(field)))];
    const finished=labels(true), active=labels(false);
    if (finished.every(x=>!active.includes(x))) return {status:"separated",field,finished,active};
  }
  return {status:"open"};
}

const versions=(answers,terminal)=>answers.map(a=>({view:a.view,proof:a.proof,visibility:visible(a,terminal)}));

export async function finalReads(compiler,file,digest,e) {
  if (!e.readSafety) return;
  const report={status:"open",digest};
  const claim={scope:"After a validated terminal commit by this build, the same instance keeps its state, revision and each listed whole view across any finite sequence of ordinary deliveries, recovery pumps and restarts.",
    rules:"One continuous SQLite history and recovery owner. Create refuses an existing ID. Entry retires earlier attempts and timers. Replay stops at terminal entry. Terminal dispatch returns before stepping. A same-schema reopen never migrates the saved state. Event IDs can still be consumed.",
    limits:"Conditional on these managed runtime rules, compiler and read proof assumptions. No promise of reaching completion, reopening successfully, or external effects. Excludes host changes, raw database edits, old or corrupt rows, upgrades and local queues."};
  try {
    const answers=checkedAnswers(e.readSafety,digest);
    if (!answers.length) return {...report,reason:"No complete public answer proof"};
    const plan=inductionPlan(compiler,file,digest,{views:true});
    const p=await enforcedProgram(compiler,file);
    if (p.machine.local) return {...report,reason:"Bound local "+p.machine.local.role+" needs queue and peer evidence"};
    if (!p.machine.terminalTags.size) return {...report,reason:"No terminal states"};
    const build=await compile(compiler,file);
    const [name,machine]=Object.entries(build.bindings).find(([k,v])=>k.endsWith("Machine") && v?.protocol);
    const views=build.bindings[name.slice(0,-"Machine".length)+"Views"];
    const fresh={...p,machine,views,info:{...p.info,digest:build.digest}};
    const rule=terminalRule(plan,p,fresh);
    const {states}=e.readSafety;
    requireThat(same(states,sorted(Object.keys(p.layout.states[machine.version]))) &&
      same(sorted(e.readSafety.versions.map(v=>v.view)),sorted(Object.keys(fresh.views))),"Changed read inventory");
    for (const a of answers) {
      const row=plan.viewReads.views.find(v=>v.view===a.view);
      requireThat(a.dispatch===readDispatch(row,states,p,fresh),"Different generated read");
    }
    report.machine=machine.name;
    report.role=machine.source.task?"task":"machine";
    report.schema=machine.version;
    report.reads=e.readSafety.evidence;
    report.rule=rule;
    report.versions=versions(answers,rule.terminal);
    report.open=e.readSafety.versions.map(a=>a.view).filter(v=>!answers.some(a=>a.view===v));
    report.replay=await reopenFinals(p,fresh,build.bindings["create"+machine.name],answers,e);
    Object.assign(report,claim,{status:"analyzed"});
    report.evidence=seal(report);
    return report;
  } catch (err) {
    if (err instanceof RequestMismatch) report.status="disagreement";
    report.error=err.message.slice(0,200);
    return report;
  }
}

export function checkedFinalReads(e,digest) {
  const x=e?.finalReads;
  if (!digest || x?.status!=="analyzed" || x.digest!==digest || x.evidence!==seal(x) ||
      !x.rule?.terminal?.length || !x.reads || x.reads!==e.readSafety?.evidence) return;
  const answers=checkedAnswers(e.readSafety,digest);
  if (!answers.length || !same(x.versions,versions(answers,x.rule.terminal))) return;
  for (const {state,views} of x.replay.samples) {
    if (!x.rule.terminal.includes(state.tag)) return;
    for (const {view,arms} of answers) {
      const arm=arms.find(a=>a.state===state.tag);
      if (!arm || !same(readAnswer(arm.evidence.formula,state),views[view])) return;
    }
  }
  return x;
}

export function finalReadLines(e,digest,brief=false) {
  const x=checkedFinalReads(e,digest);
  if (!x) return [];
  const names=x.versions.map(v=>v.view).join(", ");
  const lines=["After a terminal commit, inputs and restarts preserve "+names+" for the same instance, build and intact managed SQLite history."];
  if (brief) return lines[0].length<=126 ? lines : [];
  for (const {view,visibility:v} of x.versions) {
    if (v.status==="separated" && v.finished.length<=6 && v.finished.every(x=>JSON.stringify(x).length<=60))
      lines.push("  "+v.field+" shows completion with "+v.finished.map(x=>JSON.stringify(x)).join(" or ")+". Some labels may be unreachable.");
    if (v.status==="open") lines.push("  "+view+" · no single field proved to distinguish completion here.");
  }
  if (x.open.length) lines.push("  Whole answer left open for "+x.open.join(", ")+".");
  const tags=x.replay.samples.map(s=>s.state.tag);
  if (tags.length) lines.push("  SQLite reopen examples · "+tags.join(", ")+".");
  else lines.push(x.role==="task" ? "  Machine state only. Task service admission and reopening were not exercised here." :
    "  No terminal SQLite reopen example confirmed.");
  lines.push("  Assumes one owner and fresh data. No guarantee of completion, availability or external effects.");
  return lines;
}

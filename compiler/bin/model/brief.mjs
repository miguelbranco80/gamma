// Transcribe only a concrete replay or the verification core's inventory.
import { hash, same } from "./load.mjs";
import { pairedDecision } from "./paired-path.mjs";

const short = (s,n=126) => {
  const t = String(s).replace(/\s+/g," ").trim();
  return t.length <= n ? t : t.slice(0,n-1)+"…";
};
const value = x => x === undefined ? "absent" : short(JSON.stringify(x),35);
function when(ms) {
  if (ms>0 && Number.isSafeInteger(ms))
    for (const [unit,scale] of [["d",86400000],["h",3600000],["s",1000]])
      if (ms%scale===0) return ms/scale+unit;
  return ms+"ms";
}
const last = xs => xs?.at(-1);
const path = p => Array.isArray(p) ? p.join(".") : p;
const field = p => String(path(p)).replace(/^views\./,"").replace(/^result\./,"");
function difference(d,detail=false) {
  if (d.readFailure) {
    const name = field(d.path), a = d.before.failed, b = d.after.failed;
    if (!a) return name+" returned a value before. The candidate read failed with "+b+".";
    if (!b) return name+" failed with "+a+" before. The candidate returned a value.";
    return name+" failed in both versions. "+(a===b ? a+" gave different messages." : a+" changed to "+b+".");
  }
  if (/^timers\[\d+\]\.due(?:AtMs)?$/.test(d.path) && [d.before,d.after].every(Number.isSafeInteger))
    return field(d.path)+" changed from "+when(d.before)+" to "+when(d.after)+".";
  const key=detail && d.operation && /^pending\[\d+\]\.payload\.(.+)$/.exec(d.path)?.[1];
  if (key) {
    const line="Pending "+d.operation+" · "+key+" changed from "+JSON.stringify(d.before)+" to "+JSON.stringify(d.after)+".";
    if (short(line)===line) return line;
  }
  const a = value(d.before), b = value(d.after);
  return (d.operation ? d.operation+" " : "")+field(d.path)+
    (a===b ? " differs. See the full values in the report." : " changed from "+a+" to "+b+".");
}

const callerEvent = event => event?.kind && !event.kind.includes("::") &&
  event.attemptId==null && event.timerId==null && event.claimGen==null;

// The absent deferred flag alone cannot distinguish handling from
// ignoring. Use only the action recorded on both runs of this decision.
function pairedAction(d,detail=false) {
  const {caller:c, before, after, operation} = d;
  const event=last(d.trace)?.event;
  if (d.path==="deferred" && callerEvent(event) && c?.event===event.kind && (before===true)!==(after===true)) {
    const matches=(side,flag)=>side?.state && (side.action==="deferred" ? flag===true :
      ["handled","ignored"].includes(side.action) && same(flag,{absent:true}));
    if (!matches(c.before,before) || !matches(c.after,after)) return;
    const line=c.before.state===c.after.state ?
      "In "+c.before.state+", the previous version "+c.before.action+" "+c.event+". The new version "+c.after.action+" it." :
      c.event+" · previously "+c.before.action+" in "+c.before.state+", now "+c.after.action+" in "+c.after.state+".";
    if (short(line)===line) return line;
  }
  if (/^pending\[\d+\]$/.test(d.path) && operation) {
    const added=same(before,{absent:true}), request=added ? after : before;
    if ((added || same(after,{absent:true})) && request?.kind===operation && Number.isSafeInteger(request.attemptId)) {
      const line="Only the "+(added?"new":"previous")+" version had "+operation+" #"+request.attemptId+" pending";
      if (detail && request.payload!==undefined) {
        const full=line+" with "+JSON.stringify(request.payload)+".";
        if (short(full)===full) return full;
      }
      if (short(line+".")===line+".") return line+".";
    }
  }
}

// Caller data is useful when the same event occurs more than once.
// Either show the complete short sequence or keep the names alone.
function callerReplay(trace,title="Replay") {
  if (!trace?.[0]?.init || trace.length>5 || !Number.isSafeInteger(last(trace).atMs)) return;
  const steps=["start"];
  for (const {event} of trace.slice(1)) {
    if (!event?.kind) return;
    const data=callerEvent(event) && event.payload!==undefined ? JSON.stringify(event.payload) : "";
    if (short(data,35)!==data) return;
    steps.push(event.kind+(data?" "+data:""));
  }
  const line=title+" · "+steps.join(" → ")+" at "+when(last(trace).atMs);
  if (short(line)===line) return line;
}

export function brief(r,out) {
  const e=r.evidence ?? {}, s=e.search, d=s?.change ?? e.proof?.change;
  const rows=[r.status.toUpperCase()];
  const add=text=>{ if (text) rows.push("  "+short(text)); };
  if (e.proof?.equalBounds?.length) add("Rejected inputs may display different predicate text.");
  const restart=e.migrationHistory?.change ?? e.upgrade?.change;
  if (r.status==="changed" && restart?.replayed) {
    const show = s=>s.partial ? s.partial.settled.kind+" returned "+s.partial.reply.tag+
      " while "+s.partial.outstanding.kind+" was outstanding" :
      s.pump && s.replies?.length ? "Replay · "+s.replies.map(x=>x.tag).join(", ")+" at "+when(s.atMs) :
      s.init ? "Start "+JSON.stringify(s.init) : s.event ?
      s.event.kind+(s.event.payload===undefined ? "" : " "+JSON.stringify(s.event.payload)) : "pump at "+when(s.atMs);
    add("Replayed an old SQLite job in "+restart.state?.tag);
    restart.prefix.map(show).forEach(add);
    add("Reopen");
    restart.suffix.map(show).forEach(add);
    add(restart.path+" · "+value(restart.before)+" → "+value(restart.after));
  } else if (["changed","incompatible"].includes(r.status) && d) {
    const pair=pairedDecision(r,d,short,when);
    const action=pair && pairedAction(d,!!pair.path);
    if (d.publicChange) add(difference(d.publicChange,true));
    if (pair?.path) {
      for (const line of pair.path) add(line);
      add(pair.request);
    } else if (d.trace?.length && d.replayed) {
      // Without a bound pair, report event names only. Never attribute a
      // payload, request or caller disposition to an unbound trace.
      const names=d.trace.map(t=>t.init ? "start" : t.event?.kind ?? "pump").join(" → ");
      add((pair && callerReplay(d.trace)) || "Replay · "+names+" at "+when(last(d.trace).atMs)+(pair ? "" : " (unbound)"));
    }
    add(action ?? difference(d,!!pair?.path));
    const repeat=s?.repeat;
    if (pair && repeat?.replayed && s.repeatDigest===hash(JSON.stringify([d,repeat]))) {
      const sameAction=d.caller && same(d.caller,repeat.caller);
      const path=callerReplay(repeat.trace,sameAction?"Same handling on replay":"Another replay");
      if (path) {
        add(path);
        if (!sameAction) add(pairedAction(repeat) ?? difference(repeat));
      }
    }
  }
  for (const c of r.changes?.slice(0,2) ?? []) add(c.subject+" · "+c.text);
  for (const x of e.compatibility?.diagnostics?.slice(0,2) ?? []) add(x.code+" · "+x.message);
  for (const subject of e.core?.subjects ?? []) {
    const count=state=>subject.questions.filter(q=>q.status===state).length;
    add(subject.file+" · "+count("proved")+" proved · "+count("reached")+" reached · "+
      (count("open")+count("conditional"))+" open or conditional");
  }
  for (const f of e.core?.failures.slice(0,3) ?? []) add(f.id+" · "+f.reason);
  for (const subject of e.core?.subjects ?? []) {
    const q=subject.questions.find(q=>q.status==="refuted" && q.executions?.length);
    const step=q?.executions.find(s=>s.holds===false);
    if (step) add("Replay · "+(step.event ?? "init")+" → "+step.state);
  }
  for (const subject of e.core?.subjects ?? []) {
    for (const q of subject.questions.filter(q=>q.kind==="witness" && q.status==="reached").slice(0,2)) {
      const hit=q.executions?.find(x=>x.holds===true && x.stage==="publication");
      if (hit) add("Reach_"+q.label+" · SQLite matched "+hit.state);
    }
  }
  add(r.error ?? r.blocked ?? r.scope);
  if (out) add("Evidence in "+out+"/report.json");
  return rows.join("\n");
}

export function decisions(report) {
  const lines=[brief(report)];
  for (const subject of report.evidence.core?.subjects ?? []) {
    lines.push(subject.file);
    const groups=Map.groupBy(subject.questions,q=>q.from ? q.from+(q.event ? " → "+q.event : "") :
      q.event ?? (q.from===null ? "init" : "program"));
    for (const [key,qs] of groups) {
      lines.push("  "+key);
      for (const q of qs) lines.push("    "+q.status.toUpperCase()+"  "+q.id+
        (q.line ? (q.spec ? " spec " : " ")+"L"+q.line : "")+(q.label ? " · "+q.label : ""));
    }
  }
  return lines.join("\n");
}

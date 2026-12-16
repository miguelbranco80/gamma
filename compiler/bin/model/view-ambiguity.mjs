// A view can be perfectly readable while answering a different question.
// Only show equal answers that survive execution with guards in SQLite.
import { ArithmeticError,ContractError,ProtocolError,RefinementError,sameValue } from "../../../runtime/src/index.ts";
import { requireThat } from "./load.mjs";
import { checkFresh,describeFresh,guardedCompletion } from "./view-completion-fresh.mjs";
import { compareTerminals,terminalLine,terminalPairs } from "./view-terminal.mjs";
import { substitutions } from "./compare-probe.mjs";
import { enforcedProgram,supported } from "./compare-rules.mjs";
import { advance } from "./decision-model.mjs";
import { commitStep,decision } from "./guided-replay.mjs";
import { checkCommands } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { beforeHandoff } from "./scripted-peer.mjs";

const limits = {versions:8,groups:32,perGroup:3,steps:16,edits:12,proposals:240,runs:12,bytes:32768};
const expected = e=>[ArithmeticError,ContractError,ProtocolError,RefinementError].some(C=>e instanceof C);
const end = path=>path.at(-1);

// Consider one changed scalar on either side. Preserve tags, keys, clocks
// and claim data. A change to an earlier input may alter *both* answers.
function suggest(a,b,pairs) {
  if (pairs.size>=32 || typeof a!==typeof b || a===b) return;
  if (a && b && typeof a==="object") {
    for (const k of Object.keys(a)) if (k!=="tag" && Object.hasOwn(b,k)) suggest(a[k],b[k],pairs);
  } else if (["string","boolean","number"].includes(typeof a)) {
    for (const [x,y] of [[a,b],[b,a]]) {
      if (!pairs.has(x)) pairs.set(x,new Set());
      pairs.get(x).add(y);
    }
  }
}
function* edits(p,trace,a,b) {
  const pairs=new Map();
  suggest(a,b,pairs);
  if (!pairs.size) return;
  let count=0;
  for (let i=trace.length-1;i>=0;i--) for (const input of substitutions([p],trace[i],pairs)) {
    yield trace.with(i,input);
    if (++count===limits.edits) return;
  }
}

function sample(p,trace) {
  let frame;
  const readings=[];
  try {
    for (const input of trace) {
      if (end(readings)?.done) return;
      const step=advance(p,frame,input);
      if (!step.frame) return;
      frame=step.frame;
      const {views,done}=step.observation;
      readings.push({tag:frame.state.tag,views,done});
    }
    if (end(readings)?.done) return readings;
  } catch (error) { if (!expected(error)) throw error; }
}

function overlap(readings,version) {
  const last=end(readings);
  if (!last?.done || !Object.hasOwn(last.views,version)) return;
  const at=readings.findLastIndex(r=>!r.done && sameValue(r.views[version],last.views[version]));
  if (at>=0) return {version,at,answer:last.views[version],allVersions:sameValue(readings[at].views,last.views)};
}

// A read is possible only at a committed boundary, after all the deferred
// events of this turn. Use the terminal bit actually stored by SQLite.
async function commit(p,trace,readings) {
  return scriptedRun(p,async run=>{
    const issued=[],inputs=[],stored=[];
    let frame;
    for (const [i,input] of trace.entries()) {
      requireThat(!input.event || input.event.kind!==p.machine.local?.reply,"Needs a real local reply");
      const next=decision(p,frame,input);
      requireThat(next.frame,"Input rejected on replay");
      if (p.key && input.event && !input.event.kind.includes("::"))
        requireThat(input.event.kind==="Cancel" && !next.steps[0].ignored,"Unavailable ticket action");
      const delivered=await commitStep(run,{input,steps:next.steps});
      checkCommands(run,issued,next);
      frame=next.frame;
      const state=run.state();
      const row=run.store.db.prepare("SELECT is_terminal FROM envelopes WHERE id=?").get("sample");
      requireThat(row && sameValue(state,frame.state),"Different state after commit");
      const views=Object.fromEntries(Object.entries(p.views).map(([k,read])=>[k,read(state)]));
      const actual={tag:state.tag,done:!!row.is_terminal,views};
      requireThat(sameValue(actual,readings[i]),"Different answer or completion after commit");
      inputs.push({...delivered,atMs:input.atMs});
      stored.push(actual);
    }
    return {inputs,readings:stored,calls:run.calls,trace:run.trace,writesIssued:issued.filter(c=>!c.readonly)};
  },{startMs:trace[0].atMs});
}

export function ambiguitySearch(p,completion) {
  const open=completion?.versions.filter(v=>v.status==="open" && !v.writes?.some(w=>w.status==="separated"));
  const contrast=completion && Object.keys(p.layout.events).length && Object.values(p.layout.operations).some(o=>o.mode==="write");
  if (!open?.length && !contrast) return;
  const versions=open.slice(0,limits.versions).map(v=>v.version), groups=new Map(), gaps=new Set();
  if (open.length>versions.length) gaps.add("versions");
  function observe(step,trace) {
    if (!step.observation.done || trace.length<2) return;
    if (trace.length>limits.steps) { gaps.add("steps"); return; }
    const key=JSON.stringify([step.previous.tag,end(trace).event.kind,step.frame.state.tag]);
    if (!groups.has(key)) {
      if (groups.size>=limits.groups) { gaps.add("groups"); return; }
      groups.set(key,[]);
    }
    const seeds=groups.get(key);
    if (seeds.length>=limits.perGroup) { gaps.add("perGroup"); return; }
    if (JSON.stringify(trace).length>limits.bytes) { gaps.add("bytes"); return; }
    seeds.push(trace);
  }
  // Re-evaluate all proposals and check the entire public answer, never
  // just the field that suggested an edit. Prefer a shorter history.
  function* candidates(seeds,v) {
    for (const trace of seeds) {
      const readings=sample(p,trace);
      if (!readings) continue;
      yield trace;
      for (const r of readings.slice(0,-1).reverse())
        yield* edits(p,trace,r.views[v],end(readings).views[v]);
    }
  }
  async function replay(compiler,file,projection,out) {
    const seeds=[...groups.values()].flat().sort((a,b)=>a.length-b.length);
    const report={status:"sampled",versions,limits,seeds:seeds.length,proposals:0,runs:0,questions:[],
      scope:"Same successful read in one version on a single execution, before and after completion. "+
        "Fresh SQLite with executable rules and simulated inputs. Missing examples are inconclusive."};
    const pairs=contrast && terminalPairs(p,seeds);
    if (!versions.length && !pairs) return;
    if (!seeds.length) return {...report,status:"unreached",gaps:[...gaps]};
    try {
      const probe=await enforcedProgram(compiler,file);
      requireThat(probe.info.digest===p.info.digest,"Program changed before comparing answers");
      supported([probe]);
      let ordinary;
      const plain=async()=>ordinary??=await beforeHandoff(compiler,file,await enforcedProgram(compiler,file,probe));
      report.guarded=guardedCompletion(compiler,file,probe,projection,versions,out);
      if (report.guarded?.replyRules) await controls(report,probe,plain,seeds);
      if (pairs) report.terminals=await compareTerminals(p,probe,plain,pairs,{sample,edits,commit});
      outer: for (const v of versions) {
        const seen=new Set();
        for (const proposed of candidates(seeds,v)) {
          if (report.proposals>=limits.proposals) { gaps.add("proposals"); break outer; }
          const key=JSON.stringify(proposed);
          if (seen.has(key)) continue;
          seen.add(key);
          report.proposals++;
          const trace=JSON.parse(key);
          const readings=sample(probe,trace);
          if (!readings || !overlap(readings,v)) continue;
          if (report.runs>=limits.runs) { gaps.add("runs"); break outer; }
          const fresh=await plain();
          report.runs++;
          try {
            const history=await commit(fresh,trace,readings);
            const answer=overlap(history.readings,v);
            requireThat(answer,"No repeated answer after replay");
            report.questions.push({...answer,history});
            auditGuarded(report,history);
            break;
          } catch (e) { gaps.add(e.message.slice(0,140)); }
        }
      }
    } catch (e) { report.status="unverified"; report.error=e.message; }
    return {...report,gaps:[...gaps]};
  }
  return {observe,replay};
}

export function ambiguityLines(runs,value) {
  if (runs?.status!=="sampled") return [];
  const lines=(runs.viewAmbiguity?.questions??[]).map(({version,answer,at,history})=>{
    const live=history.readings[at].tag, event=end(history.inputs).event.kind;
    return version+" returned "+value(answer)+" both while in "+live+" and after "+event+" finished the job.";
  });
  const guarded=runs.viewAmbiguity?.guarded;
  if (guarded?.sample) for (const v of guarded.versions) {
    const message=describeFresh(v,value,true);
    if (message) lines.push(message);
  }
  const line=terminalLine(runs,value);
  if (line) lines.push(line);
  return lines;
}

// The graph comparison intentionally ignores owner guards. A conditional
// result needs a separate run through the executable checks in SQLite.
function auditGuarded(report,history) {
  for (const v of report.guarded?.versions??[]) for (const {views,done} of history.readings) {
    const miss=checkFresh(v,views,done);
    if (miss) report.disagreement??={...miss,history};
  }
}

async function controls(report,probe,plain,seeds) {
  const extra=report.guarded;
  if (!extra.versions.some(v=>v.writes?.some(w=>w.status==="separated"))) return;
  const sites=extra.replyRules.sites;
  extra.runs=0;
  for (const trace of seeds) {
    const readings=sample(probe,trace);
    if (!readings || !trace.some((input,i)=>sites.some(s=>s.event===input.event?.kind && s.from===readings[i-1]?.tag))) continue;
    if (extra.runs>=limits.runs) break;
    extra.runs++;
    try {
      const history=await commit(await plain(),structuredClone(trace),readings);
      auditGuarded(report,history);
      extra.sample=history;
      return;
    } catch (e) {extra.reason=e.message.slice(0,140);}
  }
  extra.reason??="No fresh completion after an admitted guarded answer";
}

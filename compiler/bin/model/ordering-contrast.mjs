// Try two distinct submissions of one caller event. The examples of
// checked handlers only supply data. They say nothing about the other
// order, so try both from init and keep each event ID with its payload.
import {ContractError} from "../../../runtime/src/index.ts";
import {enforcedProgram} from "./compare-rules.mjs";
import {delta} from "./compare.mjs";
import {checkEarly as agree,decideEarly,replayEarly} from "./early-input-run.mjs";
import {checkedRules} from "./event-replay.mjs";
import {hash,publicResult,requireThat,same} from "./load.mjs";
import {checkCommands,RequestMismatch} from "./replay-commands.mjs";
import {fault,valid} from "./source-inputs.mjs";

const bounds={examples:64,stores:8,elapsedMs:86400000};
const stamp=body=>hash(JSON.stringify(body));

function seeds(rules) {
  return rules.filter(r=>r.claim.cells.some(c=>c.terminal || c.queue?.kind==="write"))
    .flatMap(r=>r.examples).filter(({inputs})=>{
      if (inputs?.length!==3) return false;
      const [start,a,b]=inputs;
      return start.init && Number.isSafeInteger(start.atMs) && start.atMs>=0 && Number.isSafeInteger(a.atMs) &&
        a.event?.eventId && b.event?.eventId && a.event.eventId!==b.event.eventId &&
        a.event.kind===b.event.kind && a.atMs===b.atMs && a.atMs>=start.atMs && a.atMs-start.atMs<=bounds.elapsedMs;
    }).sort((a,b)=>Number(!!b.request)-Number(!!a.request));
}

// Prefer a pair with fewer differing fields. An early exit may prevent
// some values appearing second, so also borrow one scalar from the same
// field in another example. Revalidate the complete event either way.
function* borrow([start,a,b],other) {
  const data=b.event.payload;
  if (!data || !other || typeof data!=="object") return;
  for (const [key,value] of Object.entries(data)) {
    if (typeof value==="object" || typeof other[key]!==typeof value || other[key]===value) continue;
    yield [start,a,{...b,event:{...b.event,payload:{...data,[key]:other[key]}}}];
  }
}

function* candidates(hints,rules) {
  for (const {inputs} of hints) {
    yield* borrow(inputs,inputs[1].event.payload);
    yield inputs;
  }
  for (const {inputs} of hints) {
    for (const r of rules) if (r.event===inputs[1].event.kind)
      for (const x of r.examples) yield* borrow(inputs,x.inputs?.at(-1)?.event?.payload);
  }
}

function plan(p,inputs) {
  const path=[];
  for (const [i,input] of inputs.entries()) {
    if (!valid(p,input) || input.claimAtMs!==undefined || (i && !p.machine.inputs.events.has(input.event.kind))) return;
    const s=decideEarly(p,path.at(-1)?.frame,structuredClone(input));
    if (!s || s.steps.length!==1 || s.steps[0].ignored || s.steps[0].deferred || s.observation.emits.length ||
        s.frame.deferred.length || s.frame.timers.some(t=>t.due<=input.atMs)) return;
    const [cmd]=s.frame.pending;
    if (i<2 && (cmd || s.observation.done)) return;
    if (cmd && (s.frame.pending.length!==1 || cmd.readonly ||
        cmd.safeUntilMs!=null && cmd.safeUntilMs<=input.atMs)) return;
    path.push(s);
  }
  return path;
}

// Compare the first write or a public ending. Two unfinished frames
// without a write are outside this check, even if private data differs.
function outcome({done,views,result},call) {
  const write=call && {kind:call.kind,payload:call.payload};
  return {write,done,...done && {views,result}};
}

async function replay(p,path) {
  const last=path.at(-1), atMs=last.input.atMs;
  const {commits,calls,requests}=await replayEarly(p,structuredClone(path),undefined,{
    startMs:path[0].input.atMs,
    async after(run) {
      let steps;
      try { steps=await run.pumpAt(atMs); }
      catch (err) { throw new RequestMismatch(err.message); }
      const rows=checkCommands(run,[],last);
      agree(!steps.length && !run.emits.length && same(run.state(),last.frame.state) &&
        rows.length===run.calls.length && rows.every(r=>r.status==="Dispatched") &&
        run.calls.every(c=>c.atMs===atMs && run.store.ownsClaim(c)),"Unexpected work or adapter handoff");
    },
  });
  agree(same(commits.map(c=>c.input),path.map(s=>s.input)),"Different caller submissions");
  const {state,views}=commits.at(-1), done=p.machine.terminalTags.has(state.tag);
  const result=publicResult(p.machine,state,views);
  const ids=commits.slice(1).map(c=>c.input.event.eventId);
  return {ids,middle:commits[1].state,state,views,done,result,requests,call:calls[0]};
}

export async function orderingContrast(compiler,file,digest,e) {
  const rules=checkedRules(e?.eventRules,digest,{direct:true}), hints=seeds(rules);
  if (!hints.length) return;
  const rows=[],gaps=new Set(),seen=new Set(),explored={examples:0,stores:0};
  const report={digest,bounds,explored,rows,
    scope:"Two fresh SQLite stores. Same start and two distinct same-time caller submissions in opposite orders. The worker pumps immediately after the pair.",
    limits:"First write or public ending only. No earlier request, alarm, replay, emission or restart. Examples leave other schedules, recipient effects and intended priorities open."};
  try {
    const p=await enforcedProgram(compiler,file);
    requireThat(p.info.digest===digest && !p.machine.local,"Need the same standalone program");
    let fresh;
    for (const inputs of candidates(hints,rules)) {
      const [start,a,b]=inputs,event=a.event.kind,key=JSON.stringify(inputs);
      if (rows.some(r=>r.event===event) || seen.has(key) || same(a.event.payload,b.event.payload)) continue;
      if (explored.examples>=bounds.examples || explored.stores>=bounds.stores) {gaps.add("Search budget");break;}
      seen.add(key);
      explored.examples++;
      let paths;
      try { paths=[plan(p,inputs),plan(p,[start,b,a])]; }
      catch (err) {
        if (!fault(err) && !(err instanceof ContractError)) throw err;
        gaps.add(err.name); continue;
      }
      if (!paths.every(Boolean)) continue;
      const ends=paths.map(path=>path.at(-1));
      const expected=delta(...ends.map(s=>outcome(s.observation,s.frame.pending[0])));
      if (!expected) continue;
      fresh??=await enforcedProgram(compiler,file,p);
      const runs=[];
      for (const path of paths) {
        explored.stores++;
        runs.push(await replay(fresh,path));
      }
      const change=delta(...runs.map(r=>outcome(r,r.call)));
      agree(same(change,expected),"Different observed effect after replay");
      rows.push({event,start,pair:[a,b],runs,change});
    }
    report.status=rows.length?"sampled":"open";
  } catch (err) {
    report.status=err instanceof RequestMismatch?"disagreement":"unverified";
    report.error=err.message.slice(0,180);
  }
  const body={...report,gaps:[...gaps]};
  return {...body,evidence:stamp(body)};
}

export function checkedOrderingContrasts(report,digest) {
  if (!digest || report?.digest!==digest || report.status!=="sampled") return [];
  const {evidence,...body}=report;
  return evidence===stamp(body)?body.rows:[];
}

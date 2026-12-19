// A due timer need not run first. Try both orders at the same time and
// from the same durable inputs. This is a diagnostic, never an implicit
// policy that timers should win. The runner decides the second outcome.
import { mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteGammaStore } from "../../../runtime/src/index.ts";
import { hash,requireThat,same } from "../model/load.mjs";
import { scriptedRun } from "../model/scripted-run.mjs";
import { budget,replay,snapshot } from "./replay.mjs";
import { agrees,decisions,routes,target } from "./routes.mjs";

export function contests(g) {
  const {queue,path} = routes(g);
  const found = new Map();
  for (const from of queue) {
    const moves = g.edges[from];
    if (!moves.some(e=>e.action === "Alarm")) continue;
    const {band} = g.states[from];
    for (const {action,to} of moves) if (action === "Caller") {
      const m = g.table.moves[g.states[to].last[0]-1];
      if (!m.entered) continue;
      const key = m.edge+"/"+band;
      if (found.has(key)) continue;
      const guide = decisions(g,[...path(from),{from,action,to}]);
      const d = guide.at(-1);
      requireThat(d.timer && d.band === band && band > 0,"Alarm without an active timer");
      d.offset = band-1;
      found.set(key,guide);
    }
  }
  return [...found.values()];
}

// The store clock and process are recreated in a second run. Compare
// durable input, command statuses, generation, FIFO and timer identity.
function capture(store) {
  const rows = q=>store.db.prepare(q).all().map(r=>({...r}));
  return {...snapshot(store),envelope:rows("SELECT * FROM envelopes ORDER BY id"),
    outbox:rows("SELECT * FROM outbox ORDER BY instance_id,attempt_id"),
    deferred:rows("SELECT * FROM deferred_inbox ORDER BY seq"),
    consumed:rows("SELECT * FROM consumed_events ORDER BY instance_id,event_id")};
}
const timerAt = (s,d)=>s.timers.find(t=>t.name === d.timer.event && t.status === "Active");
const status = (s,t)=>s.timers.find(r=>r.timerId === t.timerId)?.status;

export async function alarmFirst(p,observed,timer) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-alarm-"));
  const witness = {dbPath:join(dir,"store.db"),states:[],reboots:[]};
  const inputs = observed.history.map(h=>h.input);
  const caller = inputs.at(-1), atMs = caller.atMs;
  try {
    const other = await scriptedRun(p,async run=>{
      for (const input of inputs.slice(0,-1)) await run.step(input);
      requireThat(same(capture(run.store),observed.prior),"Different durable prefix");
      const alarm = {atMs,event:{timerId:timer.timerId,kind:timer.name,payload:{at:timer.due}}};
      requireThat(run.due(alarm) === timer.timerId,"Different due timer");
      const {steps} = await run.step(alarm);
      requireThat(steps[0]?.event === timer.name && steps[0].atMs === atMs && !steps[0].ignored,
        "Alarm did not commit");
      const after = snapshot(run.store);
      requireThat(status(after,timer) === "Fired","Alarm not retired");
      const next = await run.step(caller);
      const end = capture(run.store);
      return {alarm,steps,after,caller,next:next.steps,end};
    },{startMs:inputs[0].atMs,witness});
    const db = new SqliteGammaStore({dbPath:witness.dbPath,bootId:"check",nowMs:()=>atMs});
    try { requireThat(same(capture(db),other.end),"Alarm outcome changed on reopen"); }
    finally { db.close(); }
    return {...other,reopened:true};
  } finally { rmSync(dir,{recursive:true,force:true}); }
}

export async function races(unit,g,out,{limit=12}={}) {
  const cases = contests(g);
  const rows = [];
  for (const [index,guide] of cases.entries()) {
    const d = guide.at(-1);
    const row = {edge:d.edge,from:d.from,caller:d.event,timer:d.timer.event,offsetMs:d.offset,
      target:d.to,status:"unresolved"};
    rows.push(row);
    if (index >= limit || !unit.p || unit.report.role !== "standalone") {
      row.status = "skipped";
      row.reason = index >= limit ? "race budget" : "requires standalone executable";
      continue;
    }
    const result = await replay(unit.p,unit.model,target(unit.model,guide),run=>{
      if (!agrees(guide,run) || run.followUp) return false;
      const t = timerAt(run.prior,d);
      return t && run.prior.current.state.tag === d.from && run.history.at(-1).input.atMs-t.due === d.offset &&
        status(run,t) === "Cancelled";
    },{...budget,capture,guide});
    row.search = result.stats;
    const first = result.observed;
    if (!first) {
      row.reason = result.gaps.join(", ") || "no concrete caller prefix";
      continue;
    }
    const timer = timerAt(first.prior,d);
    let second;
    try { second = await alarmFirst(unit.p,first,timer); }
    catch (e) { row.reason = e.message.slice(0,200); continue; }
    const count = first.prior.commands.length;
    const issued = end=>end.commands.slice(count).map(c=>c.kind);
    Object.assign(row,{status:"replayed",atMs:timer.due+d.offset,
      callerFirst:{state:first.state.tag,issued:issued(first)},
      alarmFirst:{state:second.end.current.state.tag,issued:issued(second.end)},
      differs:!same(first.state,second.end.current.state) || !same(first.commands,second.end.commands)});
    const data = JSON.stringify({guide,query:result.query,callerFirst:first,alarmFirst:second},null,2)+"\n";
    row.digest = hash(data);
    if (out) {
      row.file = "race-"+index+".json";
      writeFileSync(join(out,row.file),data,{flag:"wx"});
    }
  }
  return rows;
}

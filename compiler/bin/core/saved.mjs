// Read every durable obligation in one transaction on a second connection.
// The verifier only opens its own disposable stores. It never constructs
// a checkpoint by installing a solver's rows.
import { join } from "node:path";
import { backup } from "node:sqlite";
import { publicResult,requireThat } from "../model/load.mjs";
import { localQueue,prefix,readOnly } from "./tickets.mjs";

export function saved(file) {
  return readOnly(file,db=>{
    const rows = sql=>db.prepare(sql).all().map(r=>({...r}));
    const owners = rows("SELECT * FROM envelopes LEFT JOIN machine_owners ON instance_id=id ORDER BY id").map(r=>({
      id:r.id,machine:r.machine_name,schema:r.schema_ver,version:r.ver,terminal:r.is_terminal === 1,
      state:JSON.parse(r.state_json),context:JSON.parse(r.context_json),
      next:r.next_attempt_id,last:r.last_decision_ms,ignores:JSON.parse(r.ignored_json)
    }));
    const state = {owners,
      commands:rows("SELECT * FROM outbox ORDER BY instance_id,attempt_id"),
      timers:rows("SELECT * FROM timers ORDER BY timer_id"),
      inbox:rows("SELECT * FROM deferred_inbox ORDER BY seq"),
      consumed:rows("SELECT * FROM consumed_events ORDER BY instance_id,event_id"),
      counters:rows("SELECT * FROM sqlite_sequence ORDER BY name"),
      requirements:rows("SELECT * FROM runtime_requirements ORDER BY feature")
    };
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_binding'").get()) {
      Object.assign(state,localQueue(db));
      prefix(state);
    }
    return state;
  });
}

export function capture(dir) {
  const cuts = [];
  async function record(runner,action) {
    const file = join(dir,"cut-"+cuts.length+".db");
    await backup(runner.store.db,file);
    cuts.push({file,action:structuredClone(action),image:saved(file)});
  }
  return {cuts,record};
}

function ignoresAt(owner) {
  const {id,version,schema,state,ignores} = owner;
  if (ignores === null || ignores.length === 0) return ignores;
  requireThat(Array.isArray(ignores) && ignores.length === 5 &&
    ignores[0] === id && ignores[1] === schema && ignores[2] === version &&
    ignores[3] === state.tag && Array.isArray(ignores[4]),"Stale saved ignore evidence");
  return ignores[4].toSorted();
}

// Keep tags, revisions, scheduling, ownership, original tickets and every
// old public reader. Only the changed program can rename private data.
// Typed frame preservation is a separate universal question.
export function observable(image,programs,changing) {
  const {owners,...world} = image;
  const observed = owners.map(owner=>{
    const {schema,state,ignores,...fields} = owner;
    const {machine,readViews} = programs.find(p=>p.machine.name === owner.machine) ?? {};
    requireThat(machine && machine.version === schema && machine.terminalTags.has(state.tag) === owner.terminal,
      "Wrong program, schema or terminal status for "+owner.id);
    const view = {};
    const names = owner.machine === changing.machine.name ? Object.keys(changing.readViews) : Object.keys(readViews);
    for (const k of names) {
      requireThat(Object.hasOwn(readViews,k),"Missing earlier view "+k);
      view[k] = readViews[k](structuredClone(state));
    }
    const result = publicResult(machine,state,view);
    return {...fields,tag:state.tag,view,ignores:ignoresAt(owner),
      ...(owner.machine !== changing.machine.name && {state}),...(result !== undefined && {result})};
  });
  return {owners:observed,...world};
}

// The decision model addresses an active alarm by position. SQLite
// retains every generation in a fresh instance, including cancellations.
// Never infer which row was expected from the row that actually fired.
import { sameValue } from "../../../runtime/src/index.ts";

export function firing(input, alarms, check) {
  const event=input.event;
  if (!event?.timerId) return input;
  const active=alarms.filter(t=>t.status==="Active");
  // Archived, already committed histories can use the durable ID.
  const byPosition=active[event.timerId-1], byId=active.find(t=>t.id===event.timerId);
  const matches=t=>t?.name===event.kind && t.due===event.payload.at && t.due<=input.atMs;
  const fired=matches(byPosition)?byPosition:byId;
  check(matches(fired) && (fired===byId || !matches(byId)),"No matching active timer");
  fired.status="Fired";
  return {...input,event:{...event,timerId:fired.id}};
}

export function arm(alarms, owner, entered, timers) {
  if (entered) for (const t of alarms) if (t.status==="Active") t.status="Cancelled";
  for (const t of timers) alarms.push({...t,id:alarms.length+1,owner,status:"Active"});
}

export function checkTimers(db, alarms, check) {
  const rows=db.prepare("SELECT timer_id AS id, instance_id AS owner, name, due_at_ms AS due, status FROM timers ORDER BY timer_id").all();
  check(sameValue(rows,alarms),"SQLite saved different timer history");
}

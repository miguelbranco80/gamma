// Learn observed equalities from a reference release, never the candidate.
// Only one instance and one write method can own this fresh test recipient.
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { sent, snapshot } from "./copies.mjs";

const evidence = new WeakMap();
const gap = reason=>({status:"inconclusive",reason});

function fields(body) {
  const values = new Map();
  function visit(value,path) {
    if (typeof value==="string" || Number.isSafeInteger(value)) {
      values.set(path,value);
      return true;
    }
    if (!value || typeof value!=="object" || Array.isArray(value)) return false;
    const keys = Object.keys(value);
    return keys.length>0 && keys.every(k=>k && !k.includes(".") && visit(value[k],path ? path+"."+k : k));
  }
  return visit(body,"") ? values : undefined;
}

function recording(log) {
  try {
    const lines = readFileSync(log,"utf8").trimEnd().split("\n").map(line=>JSON.parse(line));
    if (lines[0]==="open") return lines.filter(entry=>entry!=="open");
  } catch { /* a partial log is inconclusive */ }
}

export async function delivery({worker,recipient,table,method},run) {
  const log = worker+".calls";
  const paths = [worker,recipient,log];
  if (typeof method!=="string" || !method || typeof table!=="string" || !/^[A-Za-z_]\w*$/.test(table) ||
      paths.some(p=>!p || p===":memory:" || existsSync(p)) || new Set(paths.map(p=>resolve(p))).size!==3)
    throw Error("Expected fresh test files and a recipient table");
  writeFileSync(log,"",{flag:"wx",mode:0o600});
  let calls;
  try {
    await run();
    calls = recording(log);
  } finally { if (existsSync(log)) unlinkSync(log); }
  if (!calls) return gap("missing or unreadable adapter recording");
  const rows = snapshot(recipient,'SELECT * FROM "'+table+'"');
  const instances = snapshot(worker,"SELECT id FROM envelopes");
  const outbox = snapshot(worker,"SELECT * FROM outbox");
  if (!rows || instances?.length!==1 || !outbox) return gap("missing or shared database evidence");
  const instance = instances[0].id;
  if (!instance || outbox.some(r=>r.instance_id!==instance || (!r.readonly && r.kind!==method)) ||
      calls.some(c=>c?.claim?.instanceId!==instance || c.claim.kind!==method))
    return gap("another possible writer");
  const observed = {method,rows:rows.length,requests:outbox.filter(r=>r.kind===method).length,sends:calls.length};
  const result = status=>Object.freeze({...observed,status});
  if (!observed.sends && !rows.length) return result("no call");
  const match = sent({instance,outbox,calls},method);
  if (!match) return {...observed,...gap("missing or inconsistent delivery evidence")};
  if (!rows.length) return result("no row");
  const values = fields(match.payload);
  if (!values) return {...observed,...gap("expected text or integer leaves")};
  const event = result(rows.length>1 || observed.sends>1 ? "multiple" : "observed");
  evidence.set(event,{values,rows});
  return event;
}

// A field has a unique observed destination only if exactly one column
// agrees on every reference run, and no other field needs that column.
// Equal values alone cannot distinguish the roles of two columns.
export function learnCopies(reference) {
  const method = reference?.[0]?.method;
  if (!method || !Array.isArray(reference) ||
      reference.some(o=>o?.method!==method || !["observed","no row","no call"].includes(o.status)))
    return gap("inconsistent reference observations");
  const samples = reference.filter(o=>o.status==="observed").map(o=>evidence.get(o));
  if (!samples.length || samples.some(s=>!s)) return gap("no comparable reference");
  const keys = [...samples[0].values.keys()];
  const sameFields = values=>values.size===keys.length && keys.every(k=>values.has(k));
  if (!samples.every(s=>sameFields(s.values))) return gap("request fields changed");
  const columns = Object.keys(samples[0].rows[0]);
  const matches = new Map();
  for (const field of keys) {
    const candidates = columns.filter(k=>samples.every(s=>s.rows[0][k]===s.values.get(field)));
    if (!candidates.length) return gap("no copy for "+field);
    const [column] = candidates;
    if (candidates.length!==1 || matches.has(column)) return gap("ambiguous copy for "+field);
    matches.set(column,field);
  }
  const pairs = Object.freeze(Object.fromEntries([...matches].map(([k,v])=>[v,k])));
  function compare(o) {
    if (o?.status==="inconclusive") return o;
    if (o?.method!==method) return gap("different operation");
    if (o.status==="no call" || o.status==="no row") return o;
    const seen = evidence.get(o);
    if (!seen) return gap("missing observation");
    if (!sameFields(seen.values)) return {...o,...gap("request fields changed")};
    const {values,rows} = seen;
    if (rows.some(r=>[...matches.keys()].some(k=>!Object.hasOwn(r,k))))
      return {...o,...gap("recipient column missing")};
    const different = keys.filter(field=>rows.some(row=>row[pairs[field]]!==values.get(field)));
    const status = o.status==="multiple" ? "multiple" : different.length ? "different" : "equal";
    return {...o,status,different};
  }
  // A unique value match can still be an unchanged constant at the host.
  const fixed = keys.filter(k=>samples.every(s=>s.values.get(k)===samples[0].values.get(k)));
  return {status:"identified",samples:samples.length,pairs,fixed,compare};
}

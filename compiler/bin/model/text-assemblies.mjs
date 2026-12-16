// A stable expression can lose the boundary between two strings. Look
// at all source sites first. Then vary just two inputs in one observed
// history and compare the calls claimed by a real SQLite runner.
import { normal } from "./outcome-concat.mjs";
import { requireThat, same } from "./load.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { valid } from "./source-inputs.mjs";
import { program } from "./upgrade-store.mjs";

const caps = { fields:32, parts:64, examples:3, runs:24, units:4096 };
const read = (obj, path) => path.reduce((v,k) => Object.hasOwn(v ?? {},k) ? v[k] : undefined,obj);

// With exactly one distinct immutable path, equal lengths force equal
// widths at each of its occurrences. See TextAssembly.oneInput.
export function singleArgument(parts) {
  const inputs = parts.filter(t => t[0] !== "lit");
  const [first] = inputs;
  if (first?.[0] === "arg" && inputs.every(t => same(t, first))) return first;
}

function describe(f,operations) {
  if (!f.joined) return;
  const operation = operations.find(op => f.name.startsWith(op + "."));
  if (!operation) return;
  const row = { field:f.name, operation, lines:f.lines, status:"open" };
  if (f.joined[0] !== "+" || (f.stable && !same(f.term,f.joined))) return { row };
  let parts;
  try { parts = normal(f.joined); }
  catch { return { row }; }
  if (parts.length > caps.parts || JSON.stringify(parts).length > caps.units) return { row, truncated:true };
  const variables = parts.filter(t => t[0] !== "lit");
  if (!variables.length) return;
  row.parts = parts;
  // Equal outputs imply equal lengths of the one varying argument,
  // then equality of the substring in its first position. Multiple reads
  // of one event kind may denote distinct answers, so require immutability.
  const first = singleArgument(parts);
  if (f.stable === true && first) {
    return { row:{ ...row, status:"identifies", argument:first.slice(1), copies:variables.length } };
  }
  const unique = v => variables.filter(t => same(t,v)).length === 1;
  for (const [i, left] of parts.entries()) {
    if (left[0] === "lit" || !unique(left)) continue;
    const gap = parts[i+1]?.[0] === "lit";
    const right = parts[i + (gap ? 2 : 1)];
    if (right && right[0] !== "lit" && unique(right))
      return { row, left, right, separator:gap ? parts[i+1][1] : "", seeds:[] };
  }
  return { row };
}

// Every referenced reply or caller event must occur exactly once here.
// This is a condition on each recorded history, never a type assumption.
function location(trace, [source,name,...path]) {
  if (source === "arg") return { obj:trace[0].init, path:[name,...path] };
  const events = trace.filter(t => t.event?.kind === name);
  if (events.length !== 1) return {};
  return { obj:events[0].event, path:["payload",...path] };
}

function substitute(trace, term, replacement) {
  const { obj, path } = location(trace,term);
  if (!obj || !path?.length || typeof read(obj,path) !== "string") return false;
  const parent = read(obj,path.slice(0,-1));
  if (typeof parent !== "object" || parent === null) return false;
  parent[path.at(-1)] = replacement;
  return true;
}

function assemble(trace, parts) {
  let text = "";
  for (const part of parts) {
    if (part[0] === "lit") text += part[1];
    else {
      const { obj, path } = location(trace,part);
      if (!obj || typeof read(obj,path) !== "string") return;
      text += read(obj,path);
    }
    if (text.length > caps.units) return;
  }
  return text;
}

async function claimed(p, seed, row, trace) {
  const expected = assemble(trace,row.parts);
  if (expected === undefined) return;
  return scriptedRun(p, async run => {
    const inputs = [];
    for (const [i,input] of trace.entries()) {
      if (!valid(p,input)) return;
      if (i === trace.length-1) {
        // A fresh runner has at most one envelope. An earlier pending
        // request must not be mistaken for a new send at this step.
        const next = run.store.db.prepare("SELECT next_attempt_id FROM envelopes").get();
        if ((next?.next_attempt_id ?? 1) > seed.attemptId) return;
      }
      const {steps,delivered} = await run.step(input);
      if (steps.length !== 1 || steps[0].ignored || steps[0].deferred ||
          steps[0].event !== (input.event?.kind ?? "init") || input.atMs !== steps[0].atMs) return;
      inputs.push({atMs:input.atMs,...delivered});
    }
    await run.claim([{kind:row.operation,attemptId:seed.attemptId,claimGen:1}]);
    const call = run.calls.find(c => c.attemptId === seed.attemptId);
    if (call?.kind !== row.operation || call.claimGen !== 1) return;
    const value = read(call.payload,row.field.slice(row.operation.length+1).split("."));
    if (typeof value !== "string" || value !== expected || assemble(inputs,row.parts) !== value) return;
    return { inputs, call, value, others:run.calls.filter(c => c !== call) };
  });
}

async function challenge(p, task, seed, result) {
  const {left,right,separator:d,row} = task;
  if ([left,right].some(([k,name]) => k === "arg" && name === p.key)) return;
  // A d B d C can be (A, B d C) or (A d B, C), even when d is empty.
  const inputs = [["A","B"+d+"C"],["A"+d+"B","C"]], pair = [];
  for (const [x,y] of inputs) {
    const trace = structuredClone(seed.trace);
    if (!substitute(trace,left,x) || !substitute(trace,right,y)) return;
    if (result.runs >= caps.runs) { result.truncated = true; return; }
    result.runs++;
    try {
      const sample = await claimed(p,seed,row,trace);
      if (!sample) return;
      pair.push(sample);
    } catch { return; } // A rejected or unavailable prefix gives no witness.
  }
  const [a,b] = pair;
  if (a.value !== b.value) return;
  return { sources:[left,right], inputs, value:a.value, samePayload:same(a.call.payload,b.call.payload),
    sameOtherRequests:same(a.others,b.others), runs:pair.map(({inputs,call}) => ({inputs,call})) };
}

export function textAssemblies(report) {
  const operations = report.automatic.requests.filter(r => r.kind !== "local").map(r => r.operation)
    .sort((a,b) => b.length - a.length);
  const tasks = report.requestSources.fields.map(f => describe(f,operations)).filter(Boolean);
  if (!tasks.length) return;
  const selected = tasks.slice(0,caps.fields);
  const open = selected.filter(t => t.seeds);
  let truncated = tasks.length > selected.length || selected.some(t => t.truncated);
  return {
    observe(step,trace) {
      for (const task of open) {
        const cmd = step.commands.find(c => c.kind === task.row.operation && step.frame.pending.includes(c));
        if (!cmd) continue;
        if (task.seeds.length >= caps.examples) { truncated = true; continue; }
        if (assemble(trace,task.row.parts) === undefined) continue;
        const key = JSON.stringify(trace.map(t => [t.event?.kind,t.atMs]));
        if (!task.seeds.some(s => s.key === key))
          task.seeds.push({key, trace:JSON.parse(JSON.stringify(trace)),attemptId:cmd.attemptId});
      }
    },
    async replay(compiler,file,digest) {
      const rows = selected.map(t => ({...t.row}));
      const result = { status:"analyzed", rows, runs:0, caps, truncated,
        scope:"Given the extracted string expression, an identifying field recovers one argument on successful fresh sends. " +
          "A shared value is an observation in two separate guarded SQLite runs with hypothetical replies. " +
          "Other fields and previous requests may differ. No conclusion about business intent, decoding or recipient behavior." };
      if (!open.some(t => t.seeds.length)) return result;
      try {
        const p = await program(compiler,file,await program(compiler,file));
        requireThat(p.info.digest === digest, "Program changed since observing joined values");
        for (const task of open) for (const seed of task.seeds) {
          const witness = await challenge(p,task,seed,result);
          if (witness) {
            const row = rows[selected.indexOf(task)];
            row.status = "shared";
            row.witness = witness;
            break;
          }
        }
      } catch (error) {
        result.status = "unverified";
        result.error = error.message.slice(0,200);
      }
      return result;
    },
  };
}

export function assemblyMessages(result) {
  if (!result || result.status !== "analyzed") return [];
  const shared = result.rows.filter(r => r.status === "shared");
  const lines = [];
  const group = ({witness:w}) => JSON.stringify([w.sources,w.inputs,w.value,w.samePayload]);
  const names = rows => rows.slice(0,4).map(r => r.field).join(", ");
  for (const [,rows] of [...Map.groupBy(shared,group)].slice(0,2)) {
    const {sources,inputs,value,samePayload} = rows[0].witness;
    const labels = sources.map(s => sources[0].at(-1) === sources[1].at(-1) ? s.slice(1).join(".") : s.at(-1)).join(" and ");
    const show = inputs.map(pair => JSON.stringify(pair)).join(" and ") + " both gave " + JSON.stringify(value);
    lines.push("Different " + labels + " gave the same " + names(rows) + ". " +
      (show.length < 130 ? show + ". " : "See --json for the two inputs. ") +
      (samePayload ? "Each request body matched." : "Other request fields differed."));
  }
  const identified = result.rows.filter(r => r.status === "identifies");
  for (const [,rows] of [...Map.groupBy(identified,r => JSON.stringify(r.argument))].slice(0,2))
    lines.push("Changing " + rows[0].argument.join(".") + " changes " + names(rows) +
      " whenever both runs send the field.");
  return lines;
}

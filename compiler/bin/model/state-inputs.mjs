// A comparison of values, not a claim about where the machine got them.
// Group direct equalities only. A shift, a sum or an inactive payload
// would need a different explanation.
import { observed } from "./invariant-samples.mjs";
import { commitStep, decision } from "./guided-replay.mjs";
import { requireThat, same } from "./load.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { program } from "./upgrade-store.mjs";

const limits = { states:8, steps:16, bytes:8192 };
class SavedMismatch extends Error {}

function selection(proof) {
  if (proof?.status!=="proved") return;
  const fields = new Map();
  for (const {tag,excluded,facts} of proof.states) {
    if (excluded) continue;
    for (const f of facts) {
      if (f.op!=="==" || Object.keys(f).length!==3 ||
          !/^saved\.\w+(\.\w+)*$/.test(f.a) || !/^start\.\w+(\.\w+)*$/.test(f.b)) continue;
      if (!fields.has(f.a)) fields.set(f.a,new Map());
      const states = fields.get(f.a);
      states.set(tag,states.has(tag) ? null : f.b);
    }
  }
  for (const [field,states] of fields) {
    const inputs = [...new Set(states.values())];
    if (states.size<=limits.states && inputs.length===2 && !inputs.includes(null)) return {field,states,inputs};
  }
}

function distinct(start,inputs) {
  const [a,b] = inputs.map(k=>observed({start},k));
  return ["boolean","string","number"].includes(typeof a) && typeof a===typeof b && a!==b;
}

function spanning({states,inputs},examples) {
  const seen = new Set();
  for (const {trace,matches} of examples) {
    const start = trace[0]?.init;
    if (!distinct(start,inputs)) return;
    for (const {step,state,value} of matches) {
      if (!trace[step] || !states.has(state) || value!==observed({start},states.get(state))) return;
      seen.add(state);
    }
  }
  if (seen.size===states.size) return examples.find(e=>new Set(e.matches.map(m=>m.value)).size===2);
}

// Require an ordinary build and a committed snapshot for every state we
// name. At least one history must show both values with the same inputs.
async function confirm(p,{field,states,inputs},path) {
  return scriptedRun(p,async run=>{
    const trace = [], matches = [];
    let frame;
    for (const input of structuredClone(path)) {
      const next = decision(p,frame,input);
      requireThat(next.frame,"Input rejected on replay");
      const step = await commitStep(run,{input,steps:next.steps});
      trace.push({atMs:input.atMs,...step});
      frame = next.frame;
      const state = run.state(), start = run.store.getContext("sample");
      if (!same(state,frame.state) || !same(start,frame.context))
        throw new SavedMismatch("SQLite saved different state or starting values after "+(input.event?.kind??"init"));
      requireThat(distinct(start,inputs),"Starting values coincide");
      const key = states.get(state.tag);
      if (!key) continue;
      const value = observed({saved:state.value},field);
      if (value!==observed({start},key))
        throw new SavedMismatch(field+" in "+state.tag+" differs from "+key);
      matches.push({step:trace.length-1,state:state.tag,value});
    }
    return {trace,matches};
  },{startMs:path[0].atMs});
}

export function stateInputs(proof) {
  const group = selection(proof);
  if (!group) return;
  const {field,states,inputs} = group;
  const paths = new Map();
  function observe({frame},trace) {
    const tag = frame.state.tag;
    if (!states.has(tag) || trace.length>limits.steps || trace.length>=(paths.get(tag)?.length??Infinity)) return;
    if (distinct(frame.context,inputs) && Buffer.byteLength(JSON.stringify(trace))<=limits.bytes) paths.set(tag,trace);
  }
  async function replay(compiler,file) {
    if (paths.size!==states.size) return;
    try {
      const probe = await program(compiler,file);
      if (probe.machine.local || probe.info.digest!==proof.digest) return;
      const p = await program(compiler,file,probe);
      const examples = [], seen = new Set();
      for (const [tag,path] of [...paths].sort((a,b)=>b[1].length-a[1].length)) {
        if (seen.has(tag)) continue;
        const example = await confirm(p,group,path);
        for (const m of example.matches) seen.add(m.state);
        examples.push(example);
      }
      if (!spanning(group,examples)) return;
      return {field,states:Object.fromEntries(states),digest:proof.digest,examples,limits,
        scope:"Equalities proved for the named states on successful fresh decisions. Guarded SQLite examples with distinct launch values. No claim of provenance or intended policy."};
    } catch (e) {
      // A guard or an unreplayable schedule can block a model sample.
      // A different value *after commit* contradicts the evidence.
      if (e instanceof SavedMismatch)
        return {disagreement:{check:"state inputs",reason:e.message,field}};
      return {skipped:e.message.slice(0,160)};
    }
  }
  return {observe,replay};
}

export function stateInputLines(proof,runs,example=false) {
  const sample = runs?.stateInputs;
  if (!sample || runs.status!=="sampled" || sample.digest!==proof?.digest || sample.digest!==runs.program?.digest) return [];
  const group = selection(proof);
  if (!group || sample.field!==group.field || !same(sample.states,Object.fromEntries(group.states))) return [];
  const path = spanning(group,sample.examples??[]);
  if (!path) return [];
  if (example) {
    const {trace,matches} = path;
    return ["SQLite · "+group.field+" on one fresh run with distinct inputs.",
      ...matches.map(({state,step})=>"  After "+(trace[step].event?.kind??"init")+" in "+state+" · "+group.states.get(state))];
  }
  return group.inputs.map(key=>{
    const tags = [...group.states.keys()].filter(tag=>group.states.get(tag)===key);
    const list = tags.length===1 ? tags[0] : tags.slice(0,-1).join(", ")+" and "+tags.at(-1);
    return "Fresh runs · "+group.field+" equals "+key+" in "+list+".";
  });
}

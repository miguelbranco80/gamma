// A successful write path may also work with one more handled input.
// Try either side of a known handler in the same state. A newly found
// run can itself supply the path through a cancellation and reissue.
import { inputsFor } from "./source-inputs.mjs";

export function insertions(g,groups,bounds) {
  const paths = [];
  for (const {row} of groups) {
    if (row.operation !== g.row.operation || row.receivedIn !== g.row.receivedIn) continue;
    const pair = row.pairs?.[0];
    const runs = pair ? [pair.before,pair.after] : row.example ? [row.example] : [];
    if (!runs.length || runs.some(s => s.inputs.length >= bounds.steps ||
        s.inputs.some(x => x.event?.kind === g.row.event))) continue;
    paths.push(runs);
  }
  paths.sort((a,b) => a[0].inputs.length-b[0].inputs.length);
  const questions = [];
  for (const offset of [0,1]) for (const runs of paths) {
    if (runs.some(s => s.anchor + offset >= s.inputs.length)) continue;
    const sides = runs.map(s => ({ extend:structuredClone(s.inputs), anchor:s.anchor+offset }));
    questions.push({from:"insertedInput",sides});
    if (questions.length === bounds.prefixes) return questions;
  }
  return questions;
}

// Reuse only starts, event bodies and suggested times. Re-entry can
// replace a timer or every pending attempt. Rebuild their identities
// from the current frame even when the old and new bodies are equal.
export function extendedInputs(p,row,{extend,anchor},index,previous,gaps) {
  if (!index) return [extend[0]];
  const inserted = index === anchor;
  const prior = index > anchor ? extend[index-1] : extend[index];
  const event = inserted ? row.event : prior.event.kind;
  const state = previous.state.tag;
  if ((inserted && state !== row.receivedIn) || !Object.hasOwn(p.machine.source.states[state]?.on ?? {},event))
    return [];
  const fields = inserted ? {now:previous.now} : {now:prior.atMs,input:prior.event.payload};
  return inputsFor(p,{event,fields,lateTimers:true,references:[extend[0].init]},previous,gaps);
}

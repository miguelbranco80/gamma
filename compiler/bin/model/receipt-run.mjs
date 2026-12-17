// Observe the exact arguments that reached generated code. A scripted
// answer and a matching state tag alone would miss a dropped payload.
import { sameValue } from "../../../runtime/src/index.ts";
import { requireThat,same } from "./load.mjs";
import { arm,checkTimers,firing } from "./timer-history.mjs";
import { writeHistory } from "./write-observer.mjs";

export function answer({ views,result }) {
  return result === undefined ? { views } : { views,result };
}

// Report the first visible difference. For a control, insist that the
// two proposed receipts differ in exactly one scalar at the same path.
export function change(a,b,single = false,path = []) {
  if (sameValue(a,b)) return;
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = Object.keys(a);
    // Compare the key sets without changing the displayed field order.
    if (same(keys.toSorted(),Object.keys(b).sort())) {
      const different = keys.filter(k => !sameValue(a[k],b[k]));
      if (single && different.length !== 1) return;
      const [k] = different;
      if (k !== undefined) return change(a[k],b[k],single,[...path,k]);
    }
  }
  if (single && (typeof a === "object" || typeof b === "object")) return;
  return { path,before:a,after:b };
}

export function observingInputs(m,observed) {
  return { ...m,
    init(init,alloc,atMs,...rest) {
      observed.push(structuredClone({ init,atMs }));
      return m.init(init,alloc,atMs,...rest);
    },
    step(state,event,alloc,atMs,...rest) {
      const input = structuredClone({ event,atMs });
      if (event.payload === undefined) delete input.event.payload;
      observed.push(input);
      return m.step(state,event,alloc,atMs,...rest);
    },
  };
}

async function run(p,prefix,plan,stats) {
  const observed = [], machine = observingInputs(p.machine,observed);
  const path = [...prefix,plan.lost,plan.last].filter(Boolean);
  const expected=[], alarms=[];
  let index=0;
  function committed(db) {
    const step=path[index++];
    expected.push(firing(step.input,alarms,requireThat));
    for (const {entered,timers} of step.alarms) arm(alarms,"sample",entered,timers);
    checkTimers(db,alarms,requireThat);
  }
  stats.replays++;
  const result = await writeHistory({ ...p,machine },structuredClone(prefix),structuredClone(plan),true,committed);
  requireThat(index===path.length,"Incomplete receipt history");
  requireThat(sameValue(observed,expected),"Different arguments, replies or clock at the generated decision");
  requireThat(sameValue([...result.start.inputs,...result.history.inputs],expected),"Different committed script");
  return result;
}

async function replay(p,prefix,test,stats) {
  const a = await run(p,prefix,{ last:test.direct },stats);
  const b = await run(p,prefix,{ lost:test.lost,last:test.recovered },stats);
  requireThat(same(a.start,b.start) && same(a.write,b.write) && same(a.history.records,b.history.records),
    "Different prefixes, write handoffs or recorded requests");
  requireThat(sameValue(a.history.inputs[0].event.payload,b.history.inputs[1].event.payload),
    "Different reply payloads");
  const direct = { ending:a.ending,history:a.history };
  const recovered = { ending:b.ending,history:b.history };
  const difference = change(answer(a.ending),answer(b.ending));
  const sameTerminal = sameValue(test.direct.frame.state,test.recovered.frame.state);
  return { start:a.start,write:a.write,direct,recovered,sameTerminal,...(difference && { difference }) };
}

export async function replayReceipts(p,test,stats) {
  const { prefix,type,matching,control } = test;
  const sample = await replay(p,prefix,test,stats);
  if (control) {
    const other = await replay(p,prefix,control,stats);
    const payload = s => s.direct.history.inputs[0].event.payload;
    const field = change(payload(sample),payload(other),true);
    const changed = ["direct","recovered"].filter(k => !sameValue(answer(sample[k].ending),answer(other[k].ending)));
    requireThat(field && changed.length === 1 && same(sample.start,other.start) && same(sample.write,other.write) &&
      same(sample.recovered.history.read,other.recovered.history.read),"Different receipt control");
    sample.control = { field,changed:changed[0],sameTerminal:other.sameTerminal,direct:other.direct,recovered:other.recovered };
  }
  return { type,matching,...sample };
}

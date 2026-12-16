// A successful run can carry information hidden from the scalar formulas.
// Change its inputs, preserving the selected exchange. Every new witness
// needs two fresh guarded SQLite runs. Failed substitutions prove nothing.
import { ContractError } from "../../../runtime/src/index.ts";
import { advance } from "./decision-model.mjs";
import { replayExchange } from "./exchange-replay.mjs";
import { requireThat, same } from "./load.mjs";
import { fault, valid } from "./source-inputs.mjs";

const limits = { leaves:24, text:2048, bytes:32768, perRow:12, probes:1024, decisions:256, replays:24 };

function slots(p,inputs) {
  const found = [];
  function visit(i,path,v) {
    if (found.length >= limits.leaves || path.length > 12) return;
    if (typeof v === "boolean" || Number.isSafeInteger(v) || (typeof v === "string" && v.length <= limits.text))
      found.push({i,path,v});
    else if (v && typeof v === "object")
      for (const [k,x] of Object.entries(v)) if (k !== "tag") visit(i,[...path,k],x);
  }
  for (const [i,{init,event}] of inputs.entries()) {
    if (init) {
      for (const [k,x] of Object.entries(init)) if (k !== p.key) visit(i,["init",k],x);
    } else if (!event.timerId && !/::(TimedOut|UncertainCrash|Expired)$/.test(event.kind))
      visit(i,["event","payload"],event.payload);
  }
  return found;
}

function change(input,{path,v},next = typeof v === "string" ? v+"x" :
    typeof v === "boolean" ? !v : v === Number.MAX_SAFE_INTEGER ? v-1 : v+1) {
  const record = path.slice(0,-1).reduce((o,k) => o[k],input);
  record[path.at(-1)] = next;
}

// Try changing a repeated string also where it is embedded in assembled
// text. No assumption about what any field encodes enters the checker.
function substitute(inputs,allowed,selected,lastOnly=false) {
  const copy = structuredClone(inputs);
  const texts = [...new Set(selected.map(s=>s.v).filter(v=>typeof v==="string" && v))];
  const atoms = texts.filter(s=>!texts.some(t=>s!==t && s.includes(t)));
  for (const s of allowed) {
    if (typeof s.v !== "string" || !s.v) {
      if (selected.includes(s)) change(copy[s.i],s);
    } else {
      let next = s.v;
      for (const atom of atoms) {
        if (lastOnly) {
          const at = next.lastIndexOf(atom);
          if (at>=0) next = next.slice(0,at+atom.length)+"x"+next.slice(at+atom.length);
        } else next = next.split(atom).join(atom+"x");
        if (next.length > limits.text) return;
      }
      change(copy[s.i],s,next);
    }
  }
  return copy;
}

function* candidates(p,row,{inputs,anchor},bounds) {
  const all = slots(p,inputs), start = all.filter(s=>!s.i), events = all.filter(s=>s.i);
  const others = events.filter(s=>s.i!==anchor);
  // In a suffix question the caller can be handled twice. Try the same
  // first occurrence on both sides, then a different second occurrence.
  // The first must keep the state tag and queue no new request. It may
  // have other effects, e.g. emitting a reason for refusing an input.
  if (row.source==="caller" && row.later && inputs.length < bounds.steps) {
    // One numeric input can be constrained to equal a start field.
    // Change both only in the second successful input. Keep the first
    // occurrence identical on both sides, even if it is refused.
    for (const selected of [[...events,...start.filter(s=>typeof s.v==="string")],all]) {
      const later = substitute(inputs,all,selected);
      if (!later || same(later[anchor],inputs[anchor])) continue;
      for (const s of events.filter(s=>s.i===anchor).slice(0,4)) {
        const first = structuredClone(inputs[anchor]);
        change(first,s);
        const insert = xs => xs.toSpliced(anchor,0,first);
        yield { left:insert(inputs), right:insert(later), repeat:true };
      }
    }
  }
  // First hold the whole start fixed. Then permit other start values,
  // leaving a service key and all timer/attempt metadata untouched.
  const allowed = [...others,...start];
  const groups = [...new Set(others.map(s=>s.i))].map(i=>others.filter(s=>s.i===i));
  const equalNumbers = start.filter(s=>typeof s.v==="number").flatMap(s=>
    others.filter(t=>t.v===s.v).map(t=>[s,t]));
  const seen = new Set();
  for (const selected of [...groups,others,allowed,...equalNumbers,...allowed.map(s=>[s])]) {
    if (!selected.length) continue;
    // The same text can appear twice in a single label. The start
    // field may own only one occurrence. Try changing just the last.
    const shared = selected.some(s=>s.i && typeof s.v==="string" && start.some(x=>x.v===s.v));
    for (const last of shared ? [false,true] : [false]) {
      const right = substitute(inputs,selected.some(s=>!s.i) ? allowed : others,selected,last);
      if (!right) continue;
      const key = JSON.stringify(right);
      if (!seen.has(key)) { seen.add(key); yield {left:inputs,right}; }
    }
  }
}

// Filter proposals using generated decisions only. Seed the replay with
// a specific occurrence, not a search for the last event of that name.
function sketch(p,row,inputs,anchor,repeat,stats) {
  const steps = [], issued = new Map();
  let frame, request, write;
  for (const [i,input] of inputs.entries()) {
    if (stats.probes >= limits.probes || !valid(p,input)) return;
    stats.probes++;
    const prev = frame, from = prev?.state.tag ?? null;
    const e = input.event;
    if (e && !Object.hasOwn(p.machine.source.states[from]?.on ?? {},e.kind)) return;
    if (e?.attemptId && !prev.pending.some(c=>c.attemptId===e.attemptId && c.kind===e.kind.split("::")[0])) return;
    if (e?.timerId && !prev.timers.some(t=>t.name===e.kind && t.due===e.payload.at)) return;
    try { frame = advance(p,prev,input).frame; }
    catch (e) {
      if (e instanceof ContractError || fault(e)) return;
      throw e;
    }
    if (!frame || frame.waiting || frame.deferred.length) return;
    const to = frame.state.tag;
    steps.push({from,to,seed:input});
    if (i===anchor) {
      if (from!==row.receivedIn || input.event.kind!==row.event ||
          (repeat && (to!==from || frame.next!==prev.next))) return;
      request = prev.pending.find(c=>c.attemptId===input.event.attemptId);
      if (request?.kind !== row.request) return;
    }
    for (const c of frame.pending) if (c.attemptId >= (prev?.next ?? 1)) issued.set(c.attemptId,c);
    if (i===inputs.length-1)
      write = frame.pending.find(c=>c.attemptId >= prev.next && c.kind===row.operation);
  }
  if (write) return { inputs, steps, anchor, issued, request, write };
}

// replayExchange checks the saved and claimed source and target. Also
// verify the intervening adapters, e.g. the payment before a lookup.
function checkOthers(plan,side) {
  for (const c of side.others) {
    const cmd = plan.issued.get(c.attemptId);
    requireThat(c.instanceId==="sample" && cmd && cmd.kind===c.kind && c.claimGen===1 && cmd.readonly===c.readonly &&
      cmd.timeoutMs===c.timeoutMs && (cmd.safeUntilMs ?? null)===c.safeUntilMs && same(cmd.payload,c.payload),
      "Different intervening adapter request during variation");
  }
}

export function variationSearch(p,bounds) {
  const stats = { candidates:0, probes:0, decisions:0, replays:0, rejected:0, guarded:0, pairs:0 };
  const gaps = new Set(), budget = {...bounds,...limits};
  const confirm = (g,{steps,anchor}) => replayExchange(p,g,{steps,anchor},budget,stats,gaps);
  async function run(g,sample,useful,add) {
    if (Buffer.byteLength(JSON.stringify(sample.inputs)) > limits.bytes) { gaps.add("input bytes"); return; }
    let attempts = 0;
    const {anchor} = sample;
    for (const q of candidates(p,g.row,sample,bounds)) {
      if (stats.probes >= limits.probes || stats.decisions >= limits.decisions ||
          stats.replays+2 > limits.replays) { gaps.add("variation budget"); return; }
      if (++attempts > limits.perRow) { gaps.add("per row"); return; }
      stats.candidates++;
      if ([q.left,q.right].some(xs=>Buffer.byteLength(JSON.stringify(xs)) > limits.bytes)) {
        gaps.add("input bytes"); continue;
      }
      const a = sketch(p,g.row,q.left,anchor,q.repeat,stats);
      if (!a) continue;
      const b = sketch(p,g.row,q.right,anchor,q.repeat,stats);
      if (!b || !same(a.request,b.request) || !useful(a,b)) continue;
      const before = await confirm(g,a);
      if (!before) continue;
      checkOthers(a,before);
      const after = await confirm(g,b);
      if (!after) continue;
      checkOthers(b,after);
      if (before.anchor!==anchor || after.anchor!==anchor || !same(before.request,after.request) ||
          !same(before.answer,after.answer) || !useful(before,after)) continue;
      stats.pairs++;
      if (add(before,after,{from:q.repeat ? "repeatedCaller" : "inputVariation"})) return;
    }
  }
  return { run, summary:()=>({bounds:limits,explored:stats,gaps:[...gaps]}) };
}

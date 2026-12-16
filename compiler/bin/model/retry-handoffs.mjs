// Look for two real write handoffs, even when the application never
// issues a lookup. A queued retry may instead expire at the pump.
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { enforcedProgram } from "./compare-rules.mjs";
import { lossTrial } from "./after-read.mjs";
import { requireThat,same } from "./load.mjs";
import { RequestMismatch } from "./replay-commands.mjs";
import { valid } from "./source-inputs.mjs";
import { program } from "./upgrade-store.mjs";

const bounds = {runs:48,extensions:12};

// A prompt retry can fit before the old cutoff while a timeout consumes
// the entire remaining window. Try a second input, keeping every event
// time fixed and moving future dates in the input by one timeout.
function moreTime(p,inputs,{atMs,timeoutMs}) {
  const {types,events,operations,args}=p.layout;
  let changed=false;
  function later(t,v,depth=0) {
    if (v===undefined || v===null || depth>12) return v;
    const child=(sub,x)=>later(sub,x,depth+1);
    if (typeof t==="string" && Object.hasOwn(types,t)) return child(types[t],v);
    if (t==="Instant" && v>atMs && Number.isSafeInteger(v+timeoutMs)) {
      changed=true;
      return v+timeoutMs;
    }
    if (Array.isArray(t) && t[0]==="refined") return child(t[1],v);
    if (Array.isArray(t) && t[0]==="record")
      for (const [k,s] of Object.entries(t[1])) v[k]=child(s,v[k]);
    return v;
  }
  const copy=structuredClone(inputs);
  for (const input of copy) {
    if (input.init) later(["record",args],input.init);
    else if (!input.event.timerId && input.event.payload!==undefined) {
      const [op,tag]=input.event.kind.split("::");
      if (["Expired","TimedOut","UncertainCrash"].includes(tag)) continue;
      const type=tag ? operations[op]?.replies[tag] : events[op];
      input.event.payload=later(type,input.event.payload);
    }
  }
  if (changed && copy.every(x=>valid(p,x))) return copy;
}
export async function retryHandoffs(compiler,file,digest,{groups,gaps:prior}) {
  if (!groups.size) return;
  const gaps = new Set(prior);
  const result = {status:"unverified",rows:[],explored:{runs:0,extensions:0},bounds,
    scope:"Immediate write after a write loses its reply. Fresh SQLite histories, one live command, prompt pump after timeout or reopening.",
    limits:"The recipient and clock are simulated. A repeated handoff may be deduplicated by the service. No inference about actual commits or untried histories."};
  try {
    const p = await enforcedProgram(compiler,file);
    requireThat(p.info.digest===digest,"Build changed before retry replay");
    if (p.machine.local) return {...result,status:"unsupported",gaps:["Needs a bound local worker"]};
    const fresh = await program(compiler,file,p);
    result.digest = digest;
    async function replay(inputs,loss,origin) {
      if (result.explored.runs>=bounds.runs) { gaps.add("runs"); return; }
      const dir = mkdtempSync(join(tmpdir(),"gamma-repeat-"));
      ++result.explored.runs;
      try {
        const {row} = await lossTrial(p,fresh,dir,{start:{inputs}},loss);
        if (!row.instead && !row.expired) return;
        if (origin!==undefined) row.laterDatesFrom = origin;
        return result.rows.push(row)-1;
      } catch (e) {
        if (e instanceof RequestMismatch || e instanceof ReferenceError || e instanceof TypeError) throw e;
        gaps.add(loss+" · "+e.message.slice(0,124));
      } finally { rmSync(dir,{recursive:true,force:true}); }
    }
    for (const traces of groups.values()) for (const inputs of traces) {
      for (const loss of ["UncertainCrash","TimedOut"]) {
        const index=await replay(inputs,loss), row=result.rows[index];
        if (!row?.expired) continue;
        if (result.explored.extensions>=bounds.extensions) { gaps.add("date extensions"); continue; }
        const later=moreTime(p,inputs,row.write);
        if (later) {
          ++result.explored.extensions;
          await replay(later,loss,index);
        }
      }
    }
    result.status=result.rows.length?"sampled":"unreached";
  } catch (e) {
    result.status=e instanceof RequestMismatch?"disagreement":"unverified";
    result.error=e.message.slice(0,160);
  }
  return {...result,gaps:[...gaps]};
}

const time=x=>x%1000===0?x/1000+"s":x+"ms";
export function retryLines(result,afterRead) {
  if (result?.status!=="sampled") return [];
  const calls = new Set(), expiries = new Set();
  for (const {loss,write,instead,expired,trace,prefix} of result.rows) {
    if (instead && afterRead?.rows.some(r=>r.instead && r.loss===loss &&
      same(r.write,write) && same(r.instead,instead))) continue;
    const when = loss==="TimedOut"?"timeout":"worker replacement";
    const next = instead??expired;
    const head = write.kind+" · "+when+" at "+time(trace[prefix].atMs)+" → ";
    const cutoff = next.safeUntilMs==null?"":" (cutoff "+time(next.safeUntilMs)+")";
    const again = write.kind===next.kind;
    const action = expired ? (again?"retry":next.kind)+" expired before handoff" :
      again ? "adapter called again with "+(same(write.payload,next.payload)?"identical":"different")+" arguments" :
      "new write to "+next.kind+" reached adapter";
    (expired ? expiries : calls).add(head+action+cutoff+".");
  }
  return [...calls,...expiries];
}

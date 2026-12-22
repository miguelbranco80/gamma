// Transcribe a single replay. Never fill in missing inputs from a
// different execution or infer a pending command from a reply.
import {hash} from "./load.mjs";

function step({init,event},i) {
  if (!i) return "start"+(Object.keys(init).length?" "+JSON.stringify(init):"");
  if (!event?.kind || init) return;
  const {kind,timerId,attemptId,claimGen,payload}=event;
  const id=attemptId??timerId;
  if (id!=null && (!Number.isSafeInteger(id) || id<1)) return;
  // Search replies always use the first claim. A different generation
  // or a dispatch schedule would need a different presentation.
  if (attemptId!=null && (timerId!=null || claimGen!==1 || !kind.includes("::"))) return;
  const text=(timerId?"timer ":"")+kind+(id?" #"+id:"");
  return text+(payload===undefined?"":" "+JSON.stringify(payload));
}

function path(trace,short,when) {
  if (!trace?.[0]?.init || trace[0].atMs!==0 || trace.length>7) return;
  if (!Object.keys(trace[0].init).length && !trace.some(x=>x.event?.attemptId)) return;
  const rows=[];
  const line=(text,atMs,prefix)=>prefix+" · "+text+" at "+when(atMs);
  // Group only simultaneous inputs. Number the parts so two equal
  // groups survive brief's deduplication. No clipping inside data.
  for (const [i,input] of trace.entries()) {
    const {atMs}=input,previous=rows.at(-1),text=step(input,i);
    if (!text || !Number.isSafeInteger(atMs) || (previous && atMs<previous.atMs) || input.claimAtMs!=null) return;
    if (atMs===previous?.atMs) {
      const both=previous.text+" → "+text;
      const title=rows.length===1 && i===trace.length-1?"Replay":"Replay 1/3";
      const merged=line(both,atMs,title);
      if (short(merged)===merged) {
        previous.text=both;
        continue;
      }
    }
    if (rows.length===3) return;
    rows.push({text,atMs});
  }
  const result=rows.map(({text,atMs},i)=>line(text,atMs,rows.length===1?"Replay":"Replay "+(i+1)+"/"+rows.length));
  if (result.every(x=>short(x)===x)) return result;
}

function request(d) {
  const cmd=d.replyTo, event=d.trace?.at(-1)?.event;
  if (!cmd || event?.claimGen!==1 || cmd.attemptId!==event.attemptId || !Number.isSafeInteger(cmd.attemptId) ||
      cmd.attemptId<1 || !event.kind.startsWith(cmd.kind+"::") || cmd.payload===undefined) return;
  const line="Before the reply · both had "+cmd.kind+" #"+cmd.attemptId+" pending with "+JSON.stringify(cmd.payload)+".";
  if (line.length<=126 && line===line.replace(/\s+/g," ")) return line;
}

export function pairedDecision(r,d,short,when) {
  const e=r.evidence,s=e.search;
  if (!d || d!==s?.change || s.status!=="changed" || s.enforcement!=="included" ||
      d.kind!=="decision" || d.replayed!==true ||
      s.replayDigest!==hash(JSON.stringify([s.before?.digest,s.after?.digest,d]))) return;
  // A separate compile binds each side to the same normalized program
  // bytes as the comparison. Never reconstruct an input from other cases.
  let anchored=true;
  for (const [index,program] of [s.before,s.after].entries()) {
    const digest=e.inputs?.[index]?.digest;
    if (!program?.digest || program.ignoredEnforcements || digest && digest!==program.digest) return;
    if (!digest) anchored=false;
  }
  if (anchored && r.status==="changed" && !s.repeat && d.path!=="deferred")
    return {path:short && path(d.trace,short,when),request:request(d)};
  return {};
}

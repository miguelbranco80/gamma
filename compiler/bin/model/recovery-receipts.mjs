// After losing a write answer the program immediately reads from that service.
// Ask what an answer containing one whole typed write argument would do.
// Neither the lookup key nor a service's answer is inferred from its log.
import { ContractError } from "../../../runtime/src/index.ts";
import { methodOf, requireThat, same } from "./load.mjs";
import { echoVariants } from "./receipt-fields.mjs";
import { accepts } from "./sample-values.mjs";

function command({ attemptId, readonly, timeoutMs, safeUntilMs, payload },kind) {
  return { kind, attemptId, readonly, timeoutMs, safeUntilMs, payload };
}

// Join the issued command, the handoff, the decision after loss and the
// new lookup claim. For a timed-out write the loss preceded process death
// and the interrupted read must be reclaimed under a new generation.
function original(p,restart,trace,read) {
  if (p.writer || p.local || !read.readonly || !restart?.claim || restart.repeated) return;
  const { saved, claim, cut } = restart;
  const after = cut === "after-write";
  if ((!after && cut !== "read-in-flight") || saved.work.length !== 1 || saved.timers.length || saved.buffered) return;
  const sent = restart.trace.at(after ? -1 : -2);
  const loss = after ? trace[0] : restart.trace.at(-1);
  if (!sent?.send || sent.readonly || sent.send.split(".")[0] !== read.kind.split(".")[0] ||
      loss?.event !== sent.send + (after ? "::UncertainCrash" : "::TimedOut") ||
      loss.deferred || loss.issued?.length !== 1 || loss.issued[0].kind !== read.kind ||
      (!after && sent.reply?.tag !== "TimedOut")) return;
  const issued = restart.trace.flatMap(t=>t.issued ?? []).filter(c=>c.attemptId === sent.attemptId);
  const [write] = issued, lookup = command(read,read.kind);
  const owner = after ? { ...write, claimGen:sent.claimGen } : { ...lookup, claimGen:read.claimGen-1 };
  // A mismatched command cannot seed a receipt. Leave any original body
  // disagreement to the complete outbox/adapter/recipient audit. During a
  // selected replay a missing proposal is itself a hard failure.
  if (!same(issued,[command(sent,sent.send)]) || !same(loss.issued,[lookup]) ||
      !same(loss.replyTo,{ attemptId:write.attemptId, claimGen:sent.claimGen }) ||
      !same(saved.work,[{ ...owner,status:"Dispatched" }]) || !same(claim,{ ...owner,instanceId:"sample" }) ||
      read.instanceId !== "sample" || read.attemptId <= write.attemptId || read.claimGen !== (after ? 1 : 2)) return;
  // Keep the recorded write distinct from the hypothetical answer.
  const records = saved.writes.filter(r=>r.kind === methodOf(write.kind));
  if (!same(records,[{ kind:methodOf(write.kind),payload:write.payload,ordinary:1,idempotent:1 }])) return;
  return { write, loss:loss.event };
}

function difference(a,b,path=[]) {
  if (same(a,b)) return [];
  if (typeof a !== "object" || a === null) return path;
  const changed = Object.keys(a).filter(k=>!same(a[k],b[k]));
  requireThat(changed.length === 1,"Expected exactly one changed receipt field");
  const [k] = changed;
  return difference(a[k],b[k],[...path,k]);
}

export function coldReceipts(p,restart,trace,read,context) {
  const source = original(p,restart,trace,read);
  if (!source) return [];
  const { write, loss } = source;
  const { operations, types } = p.layout;
  const { protocol } = p.machine;
  const [,params] = operations[write.kind].payload;
  const args = Object.entries(params).map(([name,type])=>({ name,type,value:write.payload[name] }));
  for (const [tag,type] of Object.entries(operations[read.kind].replies)) {
    if (["TimedOut","Expired","UncertainCrash"].includes(tag)) continue;
    const shape = typeof type === "string" ? types[type] : type;
    if (shape?.[0] !== "record") continue;
    const fields = Object.entries(shape[1]);
    const strings = fields.filter(([,t])=>t==="String");
    if (fields.length!==2 || strings.length!==1) continue;
    const [[free]] = strings, [slot,t] = fields.find(([key])=>key!==free);
    if (typeof t !== "string" || types[t]?.[0]!=="record") continue;
    const matching = args.filter(a=>a.type===t);
    if (matching.length !== 1) continue;
    const [base,...edits] = echoVariants(p,t,matching,16);
    if (!base) continue;
    const argument = matching[0].name;
    const generated = [];
    function offer(record,ref) {
      const reply = { tag,value:{ [slot]:structuredClone(record),[free]:ref } };
      if (!accepts(()=>protocol.reply(read.kind,reply))) return;
      try { protocol.exchange(read.kind,read.payload,context,reply); }
      catch (e) { if (e instanceof ContractError) return; throw e; }
      const changed = difference({ [slot]:base,[free]:free+"-1" },reply.value);
      generated.push({ replies:[reply], receipt:{ write:write.kind,attemptId:write.attemptId,loss,
        read:read.kind,lookupAttempt:read.attemptId,claimGen:read.claimGen,argument,slot,free,reference:ref,changed } });
    }
    offer(base,free+"-1");
    if (!generated.length) continue;
    offer(base,"");
    offer(base,free+"-2");
    for (const value of edits) offer(value,free+"-1");
    return generated;
  }
  return [];
}

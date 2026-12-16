// One instance can preserve every lookup field and still ask the same
// question as another ticket with a different write. Search for a pair,
// then require both handoffs from the ordinary service in a single store.
import { ContractError, sameValue } from "../../../runtime/src/index.ts";
import { enforcedProgram } from "./compare-rules.mjs";
import { decision } from "./guided-replay.mjs";
import { compile, requireThat, same } from "./load.mjs";
import { change } from "./receipt-run.mjs";
import { distinct, examples } from "./sample-values.mjs";
import { fault } from "./source-inputs.mjs";
import { replayTickets } from "./ticket-lookup-run.mjs";

const bounds = { prefixes:18, steps:6, alternatives:16, decisions:512, answers:12, runs:4, bytes:32768 };
const reserved = new Set(["Expired","TimedOut","UncertainCrash"]);
const bytes = x => Buffer.byteLength(JSON.stringify(x));

// Keep the same ordinary read answers, allowing a direct echo of an
// input to change with that input. Earlier replies are suggestions only.
function echo(value,before,after) {
  if (value && typeof value==="object") {
    if (Array.isArray(value)) return value.map(v=>echo(v,before,after));
    return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,echo(v,before,after)]));
  }
  const keys = Object.keys(before).filter(k=>value===before[k]);
  return keys.length===1 ? after[keys[0]] : value;
}

function* starts(p,init,gaps) {
  const {[p.key]:_,...args} = init;
  yield args;
  // Vary one non-key field at a time, including a second value for
  // whichever field was fixed by the first sample of the original task.
  const fields = Object.entries(args);
  if (fields.length>bounds.alternatives) gaps.add("fields");
  const choices = fields.slice(0,bounds.alternatives).map(([k,v])=>[k,
    examples(p,p.layout.args[k],4).filter(x=>x!==v)]);
  let n = 1;
  for (let i=0;i<4;i++) for (const [k,values] of choices) if (i<values.length) {
    if (n++>=bounds.alternatives) { gaps.add("alternatives"); return; }
    yield {...args,[k]:values[i]};
  }
}

function next(ctx,frame,input) {
  const {p,gaps,explored} = ctx;
  if (explored.decisions>=bounds.decisions) { gaps.add("decisions"); return; }
  explored.decisions++;
  try {
    const r = decision(p,frame,input);
    if (r.frame && r.steps.length===1 && !r.steps[0].ignored && !r.steps[0].deferred) return r.frame;
  } catch (e) {
    if (!fault(e) && !(e instanceof ContractError)) throw e;
    gaps.add(e.name);
  }
}

function reply(ctx,frame,c,tag,value) {
  const event = {kind:c.kind+"::"+tag,attemptId:c.attemptId,claimGen:1};
  if (value!==undefined) event.payload = value;
  return next(ctx,frame,{event,atMs:frame.now});
}

function route(ctx,seed,id,args,loss) {
  const scope = "scope", instanceId = JSON.stringify([scope,id]);
  const init = {...args,[ctx.p.key]:instanceId};
  let frame = next(ctx,undefined,{init,atMs:0});
  const calls = [];
  for (let i=0;i<=seed.length;i++) {
    if (!frame || frame.pending.length!==1) return;
    const [c] = frame.pending;
    const writing = i===seed.length-1;
    if (c.readonly===writing) return;
    if (c.safeUntilMs!=null) { ctx.gaps.add("cutoff"); return; }
    const call = {request:c,state:frame.state.tag};
    calls.push(call);
    if (i===seed.length) break;
    const e = seed[i+1]?.event;
    const tag = writing ? loss : e?.kind.split("::")[1];
    if (!writing && (!tag || reserved.has(tag) || e.kind!==c.kind+"::"+tag)) return;
    const value = writing ? (loss==="UncertainCrash" ? {attemptId:c.attemptId} : undefined)
      : echo(e.payload,seed[0].init,init);
    frame = reply(ctx,frame,c,tag,value);
    call.reply = value===undefined ? {tag} : {tag,value};
  }
  if (bytes(calls)>bounds.bytes) { ctx.gaps.add("bytes"); return; }
  const write = calls.at(-2).request, read = calls.at(-1).request;
  if (!ctx.routes.some(r=>r.write===write.kind && r.read===read.kind && r.triggers.includes(loss))) return;
  return {scope,id,instanceId,args,calls,frame,write,read};
}

// A common terminal reply is optional. In particular, exchange rules
// may reject an answer for the other ticket after both reads are sent.
function common(ctx,pair) {
  const [a,b] = pair;
  const {p,gaps} = ctx;
  const field = change(a.write.payload,b.write.payload);
  let tried = 0;
  for (const [tag,shape] of Object.entries(p.layout.operations[a.read.kind].replies)) {
    if (reserved.has(tag)) continue;
    const candidates = shape===null ? [undefined] :
      distinct([field?.before,field?.after,...examples(p,shape,4,[a.write.payload,a.args])]).filter(v=>v!==undefined);
    for (const value of candidates) {
      if (++tried>bounds.answers) { gaps.add("answers"); return; }
      const answer = value===undefined ? {tag} : {tag,value};
      if (bytes(answer)>bounds.bytes) continue;
      if (pair.every(t=>{
        const f = reply(ctx,t.frame,t.read,tag,value);
        return f && p.machine.terminalTags.has(f.state.tag) && !f.pending.length;
      })) return answer;
    }
  }
}

export async function ticketLookups(compiler,file,digest,seeds,lookups) {
  const routes = lookups.filter(r=>r.write.split(".")[0]===r.read.split(".")[0]);
  if (!routes.length || !seeds.groups.size) return;
  const gaps = new Set(seeds.gaps);
  const explored = {prefixes:0,decisions:0,comparisons:0,runs:0};
  const report = {status:"unverified",bounds,explored,samples:[],
    scope:"Two distinct request IDs in one scope and SQLite store. Compare complete read bodies after different writes to one method. The adapter context still distinguishes tickets.",
    limits:"Keyed tasks without a local peer. Ordinary reads before one write and a direct read from the same service. No dispatch cutoffs. Change the ticket and at most one other argument. Immediate simulated timeout or reopening after handoff. No process kill, recipient commit, or claim about intended identity. Missing examples are inconclusive."};
  try {
    const p = await enforcedProgram(compiler,file);
    requireThat(p.info.digest===digest,"Program changed before comparing tickets");
    if (!p.key || p.machine.local) return;
    report.program = p.info;
    const ctx = {p,routes,gaps,explored}, seen = new Set();
    let ordinary;
    search: for (const group of seeds.groups.values()) for (const seed of group) {
      if (explored.prefixes>=bounds.prefixes) { gaps.add("prefixes"); break search; }
      explored.prefixes++;
      if (!seed[0]?.init || seed.length>bounds.steps || bytes(seed)>bounds.bytes) { gaps.add("prefix"); continue; }
      const inputs = [...starts(p,seed[0].init,gaps)];
      for (const loss of ["TimedOut","UncertainCrash"]) {
        if (!routes.some(r=>r.triggers.includes(loss))) continue;
        const a = route(ctx,seed,"request-1",inputs[0],loss);
        if (!a) continue;
        const name = JSON.stringify([a.write.kind,a.read.kind,loss]);
        if (seen.has(name)) continue;
        for (const args of inputs) {
          const b = route(ctx,seed,"request-2",args,loss);
          if (!b || a.write.kind!==b.write.kind || a.read.kind!==b.read.kind) continue;
          explored.comparisons++;
          if (sameValue(a.write.payload,b.write.payload) || !same(a.read,b.read)) continue;
          if (explored.runs>=bounds.runs) { gaps.add("runs"); break search; }
          const pair = [a,b], answer = common(ctx,pair);
          if (!answer) gaps.add("no sampled common terminal reply");
          ordinary ??= await compile(compiler,file);
          requireThat(ordinary.digest===digest,"Program changed before replaying tickets");
          explored.runs++;
          const sample = await replayTickets(ordinary.bindings.gammaEntry,pair,loss,answer);
          report.samples.push(sample);
          seen.add(name);
          break;
        }
      }
    }
    report.status = report.samples.length ? "sampled" : "unreached";
  } catch (e) {
    report.samples = [];
    report.error = e.message.slice(0,240);
  }
  return {...report,gaps:[...gaps]};
}

// Keep the declared order of public fields. A distinguishing status can
// otherwise disappear behind an alphabetically earlier paragraph of text.
function visible(a,b) {
  const fields = [];
  for (const [name,v] of Object.entries(a)) {
    if (v && typeof v==="object" && b[name] && typeof b[name]==="object") {
      for (const [k,x] of Object.entries(v)) if (Object.hasOwn(b[name],k) && typeof x!=="object")
        fields.push({path:[name,k],before:x,after:b[name][k]});
    } else fields.push({path:[name],before:v,after:b[name]});
  }
  return fields.find(f=>!same(f.before,f.after)) ?? change(a,b) ??
    fields.find(f=>typeof f.before==="string") ?? {path:[],before:a,after:b};
}

export function ticketLookupLines(report) {
  const row = report?.samples?.[0];
  if (report?.status!=="sampled" || !row) return [];
  const {write,read,tickets,answer} = row;
  const loss = row.loss==="TimedOut" ? "a timeout" : "reopening";
  const field = change(...tickets.map(t=>t.calls.at(-2).payload))?.path.join(".");
  const what = field ? write+"."+field+" values" : write+" bodies";
  const lines = ["Two tickets sent different "+what+". After "+loss+", both sent the same "+read+" body."];
  if (answer && Object.keys(tickets[0].views).length) {
    const {path,before,after} = visible(...tickets.map(t=>t.views));
    const owner = answer.value===tickets[0].instanceId ? " carrying the first ticket ID" : "";
    const who = path.join(".") || "the public result";
    const text = same(before,after) ? JSON.stringify(before)+" on both tickets" :
      JSON.stringify(before)+" and "+JSON.stringify(after);
    const short = same(before,after) ? "the same value on both tickets" : "different values";
    lines.push("With identical simulated "+answer.tag+" replies"+owner+", "+who+" showed "+(text.length<=70 ? text : short)+".");
  }
  return lines;
}

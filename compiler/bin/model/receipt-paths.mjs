// Try the same typed value on two executable paths. Matching shapes
// propose a question, never a contract about what either reply means.
import { arithmetic,ContractError,sameValue } from "../../../runtime/src/index.ts";
import { enforcedProgram } from "./compare-rules.mjs";
import { decision } from "./guided-replay.mjs";
import { requireThat,same } from "./load.mjs";
import { searchReceipts } from "./receipt-search.mjs";
import { receiptAgreement } from "./receipt-equation.mjs";
import { echoVariants,receiptFields } from "./receipt-fields.mjs";
import { answer,change,replayReceipts } from "./receipt-run.mjs";
import { distinct,examples } from "./sample-values.mjs";
import { fault } from "./source-inputs.mjs";
import { program } from "./upgrade-store.mjs";
import { terminal } from "./write-observer.mjs";

const bounds = { prefixes:18,steps:12,tags:32,values:8,proposals:128,replays:12 };
const usable = step => step?.steps.length === 1 && !step.steps[0].ignored && !step.steps[0].deferred;
const operation = (p,c) => p.layout.operations[c.kind];

function attempt(p,frame,input,gaps) {
  try {
    // Preserve each timer effect. Reentering the same state, even at
    // the same instant, replaces the alarm without changing its due time.
    const alarms = [];
    const step = decision(p,frame,input,undefined,next=>{
      if (next.deferred) return;
      alarms.push({entered:next.entered,timers:next.timers.map(t=>({
        name:t.name,due:arithmetic("+",t.absolute ? 0 : input.atMs,t.delayMs),
      }))});
    });
    if (step.frame) return { ...step,input,alarms };
  } catch (e) {
    if (!fault(e) && !(e instanceof ContractError)) throw e;
    gaps.add(e.name);
  }
}

export {attempt as receiptStep};

function reply(c,tag,atMs,payload) {
  const event = { kind:c.kind+"::"+tag,attemptId:c.attemptId,claimGen:1 };
  if (payload !== undefined) event.payload = payload;
  return { event,atMs };
}

function parameters(p,c) {
  const [kind,fields] = operation(p,c).payload;
  requireThat(kind === "record","Expected a record of arguments");
  return Object.entries(fields).map(([name,type]) => {
    requireThat(Object.hasOwn(c.payload,name),"Missing operation argument");
    return { name,type,value:c.payload[name] };
  });
}

// Each concrete read argument must identify a different, whole argument
// of the write. No inference from a parameter's name or a shared leaf.
function match(args,lookup) {
  const matching = [];
  for (const item of lookup) {
    const hits = args.filter(a => same(a.type,item.type) && sameValue(a.value,item.value));
    if (hits.length !== 1 || matching.some(row => row.write === hits[0].name)) return;
    matching.push({ write:hits[0].name,read:item.name,type:item.type });
  }
  if (matching.length) return matching;
}

function replies(p,c) {
  return Object.entries(operation(p,c).replies).filter(([tag,type]) =>
    type !== null && !["TimedOut","Expired","UncertainCrash"].includes(tag));
}

// Reuse a whole typed argument inside the proposed reply, e.g. a nested
// request record, and vary the remaining fields. Guards still run.
function proposals(p,type,args) {
  function fill(t,value,depth = 0,free) {
    const hits = args.filter(a => same(a.type,t));
    if (depth && hits.length === 1) {
      if (!free?.()) return hits[0].value;
      if (!sameValue(value,hits[0].value)) return value;
      return examples(p,t,2).find(v => !sameValue(v,hits[0].value)) ?? value;
    }
    const shape = typeof t === "string" ? p.layout.types[t] : t;
    if (depth >= 12 || shape?.[0] !== "record") return value;
    return Object.fromEntries(Object.entries(shape[1]).map(([k,v]) => [k,fill(v,value[k],depth+1,free)]));
  }
  const echo = echoVariants(p,type,args,bounds.values);
  const values = examples(p,type,bounds.values);
  const bound = distinct(values.map(v => fill(type,v))), mixed = [];
  // A single string argument might fill both a guard key and a receipt.
  // Free one substitution at a time while retaining all the others.
  for (let i=0; values.length && i<bounds.values; i++) {
    let visited = 0;
    const value = fill(type,values[0],0,() => visited++ === i);
    if (visited <= i) break;
    mixed.push(value);
  }
  // A receipt can wrap the entire request alongside a reference. Vary a
  // single leaf of that request while retaining every surrounding field.
  const nested = [], shape = typeof type === "string" ? p.layout.types[type] : type;
  if (!echo.length && bound.length && shape?.[0] === "record") {
    for (const [k,t] of Object.entries(shape[1])) {
      for (const v of echoVariants(p,t,args,bounds.values).slice(1))
        nested.push({ ...bound[0],[k]:v });
      if (nested.length >= bounds.values) break;
    }
  }
  return distinct([...echo,...bound.slice(0,2),...mixed,...bound,...nested,...values]).slice(0,bounds.values);
}

function route(p,inputs,stats,gaps,proof,loss) {
  if (!inputs.length || inputs.length > bounds.steps) { gaps.add("steps"); return; }
  const prefix = [];
  for (const input of inputs) {
    const step = attempt(p,prefix.at(-1)?.frame,input,gaps);
    if (!step) return;
    prefix.push(step);
  }
  const interrupted=interruptReceipt(p,prefix,stats,gaps,loss);
  if (!interrupted) return;
  const {write,read}=interrupted;
  const args = parameters(p,write), lookup = parameters(p,read);
  const matching = match(args,lookup) ?? receiptFields(p,proof,write,read,args,lookup);
  if (!matching) { gaps.add("unmatched lookup arguments"); return; }
  return { ...interrupted,args,matching };
}

export function interruptReceipt(p,prefix,stats,gaps,loss) {
  const { frame } = prefix.at(-1), [write] = frame.pending;
  if (frame.pending.length !== 1 || write.readonly || (write.safeUntilMs != null && write.safeUntilMs <= frame.now) ||
      !p.machine.inputs.replies.has(write.kind+"::"+loss)) return;
  const reopen = loss==="UncertainCrash";
  const atMs = frame.now + (reopen ? 0 : write.timeoutMs);
  if (!Number.isSafeInteger(atMs) || (!reopen && atMs <= frame.now)) return;
  const payload = reopen ? { attemptId:write.attemptId } : undefined;
  const lost = attempt(p,frame,reply(write,loss,atMs,payload),gaps);
  if (!usable(lost)) return;
  if (reopen) stats.reopens++;
  else stats.timeouts++;
  const [read] = lost.frame.pending;
  if (!read?.readonly || lost.frame.pending.length !== 1 || !same(lost.queued,[[read]])) return;
  stats.reads++;
  if (write.kind.split(".")[0] !== read.kind.split(".")[0]) { gaps.add("different services"); return; }
  return { prefix,frame,write,lost,read };
}

function* trials(p,r,stats,gaps) {
  const { frame,write,lost,read,args } = r;
  const directTags = replies(p,write), readTags = replies(p,read);
  // Do not truncate a tag list and accidentally hide an ambiguity.
  if (Math.max(directTags.length,readTags.length) > bounds.tags) { gaps.add("tags"); return; }
  if (!directTags.some(([,t]) => readTags.some(([,u]) => same(t,u)))) {
    gaps.add("no shared payload type");
    return;
  }
  for (const [tag,type] of directTags) {
    const hits = readTags.filter(([,t]) => same(t,type));
    if (!hits.length) continue;
    if (hits.length !== 1 || directTags.filter(([,t]) => same(t,type)).length !== 1) {
      gaps.add("ambiguous reply type");
      continue;
    }
    const [[found]] = hits;
    const key = JSON.stringify([write.kind,tag,read.kind,found,frame.state.tag]);
    const seen = [];
    for (const value of proposals(p,type,args)) {
      if (stats.proposals >= bounds.proposals) { gaps.add("proposals"); return; }
      stats.proposals++;
      const direct = attempt(p,frame,reply(write,tag,frame.now,value),gaps);
      const recovered = attempt(p,lost.frame,reply(read,found,lost.frame.now,value),gaps);
      if (![direct,recovered].every(step => usable(step) && p.machine.terminalTags.has(step.frame.state.tag))) continue;
      const a = answer(terminal(p,direct.frame.state)), b = answer(terminal(p,recovered.frame.state));
      const different = !sameValue(a,b);
      const control = seen.find(s => change(s.value,value,true) &&
        sameValue(s.a,a) !== sameValue(s.b,b));
      const test = { ...r,key,type,direct,recovered };
      if (control && (different || control.different)) {
        const [first,second] = control.different ? [control.test,test] : [test,control.test];
        yield { ...first,control:second,rank:3 };
        break;
      }
      seen.push({ a,b,value,test,different });
      yield { ...test,rank:different ? 2 : 1 };
    }
  }
}

export async function receiptPaths(compiler,file,digest,seeds,proof,out,loss="TimedOut") {
  if (!seeds.groups.size) return;
  requireThat(["UncertainCrash","TimedOut"].includes(loss),"Invalid loss tag");
  const gaps = new Set(seeds.gaps), best = new Map();
  const explored = { prefixes:0,timeouts:0,reopens:0,reads:0,proposals:0,replays:0 };
  const report = { status:"unverified",bounds,explored,samples:[],
    scope:loss==="UncertainCrash" ?
      "Real SQLite runs with the same prefix, recorded write and hypothetical typed payload. Compare the immediate answer with a read from the same service after reopening under a new owner. No process kill." :
      "Real SQLite runs with the same prefix, recorded write and hypothetical typed payload. Compare immediate reply with a simulated timeout at the adapter deadline followed by one read from the same service.",
    limits:"Unique shared reply types. A lookup matches whole arguments or a proved projection also matched at runtime. No assumption of a shared business key, correct recipient or required equality. Clocks differ. Terminal views or raw results only. Samples do not establish equivalence." };
  try {
    const p = await enforcedProgram(compiler,file);
    requireThat(p.info.digest === digest,"Program changed during receipt replay");
    if (p.machine.local) return;
    report.program = p.info;
    outer: for (const group of seeds.groups.values()) for (const inputs of group) {
      if (explored.prefixes >= bounds.prefixes) { gaps.add("prefixes"); break outer; }
      explored.prefixes++;
      const r = route(p,inputs,explored,gaps,proof,loss);
      if (!r) continue;
      for (const test of trials(p,r,explored,gaps)) {
        if ((best.get(test.key)?.rank ?? 0) < test.rank) best.set(test.key,test);
      }
    }
    const ordinary = best.size && await program(compiler,file,p);
    const tests = [];
    for (const test of [...best.values()].sort((x,y) => y.rank-x.rank)) {
      if (explored.replays + (test.control ? 4 : 2) > bounds.replays) { gaps.add("replays"); continue; }
      report.samples.push(await replayReceipts(ordinary,test,explored));
      tests.push(test);
    }
    report.status = report.samples.length ? "sampled" : "unreached";
    if (report.samples.length) {
      report.agreement = receiptAgreement(compiler,file,p,report.samples,out);
      if (report.agreement.rows.some(r=>r.status==="disagreement")) report.status = "disagreement";
      else await searchReceipts(compiler,file,p,ordinary,tests,report,gaps,(test,payload,t,u)=>{
        const again = (frame,step,atMs)=>attempt(p,frame,{atMs,event:{...step.input.event,payload}},gaps);
        const direct = again(test.frame,test.direct,t), recovered = again(test.lost.frame,test.recovered,u);
        if ([direct,recovered].every(s=>usable(s) && p.machine.terminalTags.has(s.frame.state.tag)))
          return { ...test,direct,recovered,control:undefined };
      });
    }
  } catch (e) { report.samples = []; report.error = e.message.slice(0,240); }
  return { ...report,gaps:[...gaps] };
}

export function printReceiptPaths(report,value,reopened) {
  const active = [report,reopened].filter(r=>r?.status==="sampled");
  const samples = active.flatMap(r=>r.samples);
  const rows = active.flatMap(r=>r.agreement?.rows.filter(x=>x.status==="proved") ?? []);
  const groups = Map.groupBy(rows,r=>JSON.stringify([r.from,r.direct,r.recovered,r.checking]));
  for (const group of [...groups.values()].slice(0,3)) {
    const [row] = group, losses = group.map(r=>r.loss).join(" or ");
    console.log("  Proved from " + row.from + " · " + row.direct + " and " + row.recovered +
      " after " + losses + " via " + row.checking);
    console.log("    Same receipt and starting data → same terminal state and value if both paths finish.");
  }
  for (const s of samples.filter(s=>!s.difference && s.sameTerminal===false).slice(0,3)) {
    const [first] = s.direct.history.inputs, [lost,last] = s.recovered.history.inputs;
    console.log("  Same displayed answer, different terminal data · " + first.event.kind +
      " versus " + last.event.kind + " after " + lost.event.kind + ".");
  }
  for (const { direct,recovered,difference,control,suggested } of samples.filter(s => s.difference).slice(0,3)) {
    const a = direct.history.inputs[0], b = recovered.history.inputs[1];
    const when = recovered.history.reboots.length ? "reopening" : "timeout";
    console.log("  Same typed reply payload · " + a.event.kind + " at " + a.atMs + " ms and " +
      b.event.kind + " after " + when + " at " + b.atMs + " ms");
    if (suggested?.field) {
      const {path,before,after} = suggested.field;
      console.log("    With " + (path.join(".") || "the reply") + " changed from " + value(before) +
        " to " + value(after) + ", the two paths finished in " + direct.ending.tag + " and " + recovered.ending.tag + ".");
    } else if (direct.ending.tag!==recovered.ending.tag) {
      console.log("    Ended in " + direct.ending.tag + " directly and " + recovered.ending.tag + " via lookup.");
    }
    console.log("    " + difference.path.join(".") + " → " + value(difference.before) + " directly, " +
      value(difference.after) + " via lookup.");
    if (control) console.log("    Changing " + (control.field.path.join(".") || "the payload") + " from " +
      value(control.field.before) + " to " + value(control.field.after) + " changed only the " + control.changed + " answer.");
  }
}

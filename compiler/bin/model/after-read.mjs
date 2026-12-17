// A paired receipt shows what a matching answer does. Ask the *same*
// read all its payload-free alternatives, after a timeout and a reopen.
// Whether any of those tags permits a later success belongs to the service.
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { enforcedProgram } from "./compare-rules.mjs";
import { commitStep,decision } from "./guided-replay.mjs";
import { requireThat,same } from "./load.mjs";
import { checkCommands,RequestMismatch } from "./replay-commands.mjs";
import { retryCounts } from "./retry-counts.mjs";
import { observingInputs } from "./receipt-run.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { program } from "./upgrade-store.mjs";
import { handoff,retired } from "./write-observer.mjs";

const bounds = {seeds:3,answers:8,next:4,runs:40};
const snapshot = (p,state)=>({state,terminal:p.machine.terminalTags.has(state.tag),
  views:Object.fromEntries(Object.entries(p.views).map(([k,view])=>[k,view(state)]))});
const reply = (call,tag,payload)=>({
  atMs:call.atMs+(tag==="TimedOut" ? call.timeoutMs : 0),
  event:{kind:call.kind+"::"+tag,attemptId:call.attemptId,claimGen:call.claimGen,...(payload===undefined?{}:{payload})}
});

function options(p,frame) {
  if (p.machine.terminalTags.has(frame.state.tag) || frame.pending.length) return [];
  const on = p.machine.source.states[frame.state.tag].on;
  const choices = Object.keys(on).filter(k=>p.layout.events[k]===null)
    .map(kind=>({event:{kind},atMs:frame.now}));
  if (frame.timers.length===1) {
    const [{name:kind,due:at}] = frame.timers;
    choices.push({event:{kind,timerId:1,payload:{at}},atMs:Math.max(frame.now,at)});
  }
  return choices;
}

// A write can be repeated directly even when no receipt could be found.
// Accept just a proposed prefix for that case. A lookup continuation
// needs the exact earlier history and the same read arguments.
export async function lossTrial(p,fresh,dir,seed,loss,lookup) {
  const {start} = seed;
  const witness = {dbPath:join(dir,"worker.db"),states:[],reboots:[],reclaims:[]};
  const observed = [], machine = observingInputs(fresh.machine,observed);
  return scriptedRun({...fresh,machine},async run=>{
    let frame;
    const trace = [],expected = [];
    const observe = ()=>snapshot(fresh,run.state());
    async function step(input) {
      const next = decision(p,frame,input);
      requireThat(next.frame && next.steps.length===1 && !next.steps[0].ignored && !next.steps[0].deferred,
        "Need one handled event");
      const actual = await commitStep(run,{input,...next});
      frame = next.frame;
      checkCommands(run,expected,next);
      if (!same(run.state(),frame.state) || !same(run.store.getContext("sample"),frame.context))
        throw new RequestMismatch("Generated decision differs from stored data");
      trace.push({atMs:input.atMs,...actual});
      if (!same(observed,trace)) throw new RequestMismatch("Delivered input differs from the generated decision input");
    }

    for (const input of start.inputs) await step(input);
    requireThat(same(trace,start.inputs) && frame.pending.length===1,"Different prefix");
    const [first] = frame.pending;
    requireThat(!first.readonly && p.machine.inputs.replies.has(first.kind+"::"+loss),"No matching write");
    const sent = await handoff(run,first,frame.now,1);
    const write = sent.call;
    checkCommands(run,expected,{queued:[]});
    if (lookup) requireThat(same(run.state(),start.state) && same(write,seed.write) &&
      same(run.calls,start.calls),"Different write history");
    const crash = loss==="UncertainCrash";
    const previous = run.store.bootId;
    await step(reply(write,loss,crash ? {attemptId:write.attemptId} : undefined));
    retired(run,first,sent,"Settled");
    requireThat((previous!==run.store.bootId)===crash && witness.reboots.length===Number(crash),"Different restart history");
    const row = {loss,write,trace,prefix:start.inputs.length,reboots:witness.reboots,afterLoss:observe()};
    const claim = async c=>{
      const sent = await handoff(run,c,frame.now,1+Number(crash));
      checkCommands(run,expected,{queued:[]});
      return sent;
    };
    if (frame.pending.length!==1) {
      requireThat(row.afterLoss.terminal && !frame.pending.length,"No isolated first read");
      return {row};
    }
    const [read] = frame.pending;
    if (!lookup && read.readonly) return {row};
    if (!read.readonly && read.safeUntilMs!==undefined && read.safeUntilMs<=frame.now) {
      // Expiry must be produced by the real pump with no second handoff.
      const n = run.calls.length;
      await step(reply({...read,atMs:frame.now,claimGen:1},"Expired",{at:frame.now}));
      if (run.calls.length!==n) throw new RequestMismatch("Expired request reached an adapter");
      row.expired = read;
      row.afterExpiry = observe();
      return {row};
    }
    const sentRead = await claim(read);
    if (!read.readonly) {
      row.instead = sentRead.call;
      return {row};
    }
    const {tag,index,gaps,menu} = lookup;
    const {read:known,inputs} = seed.recovered.history;
    requireThat(read.kind===known.kind && same(read.payload,known.payload),"Different first lookup");
    row.read = sentRead.call;
    await step(reply(row.read,tag));
    retired(run,read,sentRead,"Settled");
    row.answer = tag;
    row.afterRead = observe();
    const actions = options(p,frame);
    menu.count = Math.max(1,actions.length);
    if (menu.count>bounds.next) gaps.add("next inputs");
    const input = actions[index];
    if (input) {
      await step(input);
      row.next = trace.at(-1);
      row.afterNext = observe();
    }
    if (frame.pending.length===1) {
      const [queued] = frame.pending, follow = await claim(queued);
      row.follow = follow.call;
      if (queued.readonly && queued.kind===read.kind && same(queued.payload,read.payload)) {
        // Use the old receipt only as a possible reply to the identical
        // question. It cannot justify a claim about the actual recipient.
        const answer = inputs[1].event;
        const tag = answer.kind.split("::")[1];
        if (answer.kind===queued.kind+"::"+tag && !["TimedOut","Expired"].includes(tag)) {
          await step(reply(follow.call,tag,answer.payload));
          retired(run,queued,follow,"Settled");
          row.later = {tag,answer:observe()};
        }
      }
    }
    return {row};
  },{startMs:start.inputs[0].atMs,witness});
}

export async function afterRead(compiler,file,e,out) {
  const digest = e.currentExecutions?.program?.digest;
  if (!digest) return;
  const seeds = new Map(),gaps = new Set();
  for (const report of [e.receiptPaths,e.reopenedReceipts]) {
    if (report?.status!=="sampled" || report.program?.digest!==digest) continue;
    for (const s of report.samples) {
      const read = s.recovered.history.read;
      if (!read?.readonly) continue;
      const id = JSON.stringify([s.start.inputs,s.write,read.kind,read.payload]);
      if (!seeds.has(id)) seeds.set(id,s);
    }
  }
  if (!seeds.size) return;
  const result = {status:"unverified",digest,bounds,explored:{runs:0},rows:[],
    scope:"Fresh SQLite runs through an isolated write and a matching read after timeout or owner replacement. Observe a reply without data, then at most one caller or timer and a further request.",
    limits:"Simulated service and clock. A later reply to the same question is hypothetical. A terminal answer concerns this instance. Untried events, other schedules, recipient guarantees and business meaning remain open."};
  try {
    const p = await enforcedProgram(compiler,file);
    requireThat(p.info.digest===digest,"Source changed before replaying read alternatives");
    const fresh = await program(compiler,file,p);
    if (seeds.size>bounds.seeds) gaps.add("prefixes");
    for (const seed of [...seeds.values()].slice(0,bounds.seeds)) {
      const read = seed.recovered.history.read;
      const tags = Object.entries(p.layout.operations[read.kind].replies)
        .filter(([name,t])=>t===null && !["UncertainCrash","Expired"].includes(name)).map(([name])=>name);
      if (tags.length>bounds.answers) gaps.add("read replies");
      for (const loss of ["TimedOut","UncertainCrash"]) {
        if (!p.machine.inputs.replies.has(seed.write.kind+"::"+loss)) continue;
        answers: for (const tag of tags.slice(0,bounds.answers)) {
          const menu = {count:1};
          for (let i=0;i<Math.min(menu.count,bounds.next);i++) {
            if (result.explored.runs>=bounds.runs) { gaps.add("runs"); break answers; }
            ++result.explored.runs;
            const dir = mkdtempSync(join(tmpdir(),"gamma-next-read-"));
            try {
              const {row} = await lossTrial(p,fresh,dir,seed,loss,{tag,index:i,gaps,menu});
              result.rows.push(row);
              if (!row.read) break answers;
            } catch (err) {
              if (err instanceof RequestMismatch) {
                result.status="disagreement";
                result.error=err.message;
                return result;
              }
              if (err instanceof ReferenceError || err instanceof TypeError) throw err;
              gaps.add(loss+" / "+tag+" · "+err.message.slice(0,118));
            } finally { rmSync(dir,{recursive:true,force:true}); }
          }
        }
      }
    }
    const counts = await retryCounts(compiler,file,e.currentInduction,p,fresh,result.rows,out);
    if (counts) result.retryCounts = counts;
    result.status = result.rows.length ? "sampled" : "unreached";
  } catch (err) {
    if (err instanceof RequestMismatch) result.status = "disagreement";
    result.error=err.message.slice(0,160);
  }
  result.gaps = [...gaps];
  return result;
}

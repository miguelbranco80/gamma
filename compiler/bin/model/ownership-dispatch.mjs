// A field mismatch can involve two live writes. Ask whether settling
// one actually retires its sibling and sends the same handle's field
// again. Start from scratch with a real pump, without a restart.
import { commitStep,decision } from "./guided-replay.mjs";
import { methodOf,requireThat,same } from "./load.mjs";
import { fieldReads } from "./ownership-field.mjs";
import { observe } from "./ownership-probe.mjs";
import { follow } from "./ownership-store.mjs";
import { observingInputs } from "./receipt-run.mjs";
import { checkCommands, RequestMismatch, snapshot } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";

const at = (state,path)=>path.reduce((v,k)=>v[k],state);
const body = ({attemptId,...c})=>c;

async function replay(p,machine,w) {
  const inputs = [], issued = [], trace = [], commits = [];
  const tag = w.reply.split("::")[1];
  const reply = c=>({atMs:0,event:{kind:c.kind+"::"+tag,attemptId:c.attemptId,claimGen:1}});
  return scriptedRun({machine:observingInputs(machine,inputs)},async run=>{
    let frame;
    const image = ()=>snapshot(run);
    async function commit(input) {
      const next = decision(p,frame,input);
      requireThat(next.frame && next.steps.length===1 && !next.steps[0].ignored && !next.steps[0].deferred,
        "Expected one live decision");
      const actual = await commitStep(run,{...next,input});
      trace.push({atMs:0,...actual});
      frame = next.frame;
      requireThat(same(trace,inputs) && same(frame.state,run.state()) &&
        same(frame.context,run.store.getContext("sample")) && !frame.timers.length && !frame.deferred.length,
        "Unexpected committed input or state");
      commits.push(image());
      return checkCommands(run,issued,next);
    }
    async function dispatch() {
      await run.claim(frame.pending.map(c=>reply(c).event));
      const rows = checkCommands(run,issued,{queued:[]});
      for (const c of frame.pending) {
        const call = run.calls.find(a=>a.attemptId===c.attemptId);
        requireThat(call?.atMs===0 && run.store.ownsClaim(call) &&
          rows.find(r=>r.attemptId===c.attemptId)?.status==="Dispatched","Missing live adapter call");
      }
    }
    await commit(structuredClone(w.trace[0]));
    if (frame.pending.length!==2 || frame.pending.some(c=>c.readonly ||
        methodOf(c.kind)!==methodOf(w.command.kind))) return;
    const sibling = frame.pending.find(c=>c.attemptId!==w.command.attemptId);
    requireThat(frame.pending.some(c=>same(c,w.command)) && same(frame.state,w.handoff.state),
      "Different issuing decision");
    await dispatch();
    const rows = await commit(reply(w.command));
    const [next] = frame.pending;
    if (frame.pending.length!==1 || next.attemptId===sibling.attemptId || !same(body(next),body(w.command))) return;
    if (rows.find(r=>r.attemptId===sibling.attemptId)?.status!=="Cancelled")
      throw new RequestMismatch("SQLite kept a write retired in the generated decision");
    await dispatch();
    const saved = image();
    const late = await run.step(reply(sibling));
    if (late.steps.length || !same(saved,image())) throw new RequestMismatch("A cancelled reply changed the instance");
    const final = await commit(reply(next));
    if (!machine.terminalTags.has(frame.state.tag) || frame.pending.length) return;
    requireThat(final.every(r=>r.status===(r.attemptId===sibling.attemptId ? "Cancelled" : "Settled")) &&
      run.calls.length===3 && run.calls.every(c=>!run.store.ownsClaim(c)) &&
      same(trace.slice(0,2),w.trace),"Different handoffs or close history");
    return {trace,calls:run.calls,commits,lateBeforeLast:reply(sibling),terminal:frame.state.tag};
  });
}

// A slot bridges a confirmed SQLite round trip. Within one decision,
// follow only the original object or a tracked defensive copy. Neither
// equal arguments nor equal records can establish this connection.
function connect(pair,sites,w,history,consistent) {
  const [issue,first,last] = history;
  const hit = follow(pair,w,history.slice(0,2));
  requireThat(same(hit.command,w.command) && same(hit.slots,w.slots) && same(hit.reads,w.reads) &&
    same(hit.handle,w.handle) && first.closes[0].line===w.line && first.closes[0].ordinal===w.ordinal,
    "Different request origin on replay");
  if (last.closes.length!==1) return;
  const [close] = last.closes;
  const site = sites.find(s=>s.state===close.state && s.reply===close.event.kind &&
    s.line===close.line && s.ordinal===close.ordinal && s.resource===w.resource);
  if (!site) return;
  const repeated = follow(pair,site,history);
  if (site.continuity.status==="carried" && !consistent(site.continuity,repeated))
    return {status:"disagreement",error:"The repeated write contradicts the source ownership proof for "+site.reply};
  if (repeated.introduced) return;
  const sibling = issue.step.outboxCmds.find(c=>c.attemptId!==hit.command.attemptId);
  const cancelled = fieldReads(pair,w,history,{command:sibling,queued:0,slots:hit.slots});
  for (const read of hit.reads.filter(r=>r.different)) {
    const matches = r=>!r.different && r.argument===read.argument && r.field===read.field;
    if (!cancelled?.reads.some(matches) || !repeated.reads?.some(matches)) continue;
    const held = at(first.before,read.slot), carried = at(first.step.nextState,repeated.slots[0]);
    if ((first.copies.get(carried)??carried)!==held) continue;
    return {argument:read.argument,field:read.field,slot:read.slot,closed:hit.slots[0],
      cancelled:sibling.attemptId,cancelledLine:cancelled.sendLine,
      again:repeated.command.attemptId,sendLine:repeated.sendLine,
      carried:{state:site.state,slot:repeated.slots[0],closeLine:site.line,ordinal:site.ordinal}};
  }
}

export async function dispatchClose(p,pair,sites,w,consistent) {
  if (w.trace.length!==2 || w.trace.some(i=>i.atMs!==0) || w.command.readonly ||
      w.trace[1].event.payload!==undefined || w.queued!==0) return;
  const history = [];
  try {
    const plain = await replay(p,pair.plain,w);
    if (!plain) return;
    pair.closes.length = 0;
    const observed = await replay(p,observe(pair,history),w);
    requireThat(same(plain,observed) && history.length===3,"Close observer changed the adapter history");
    const link = connect(pair,sites,w,history,consistent);
    if (!link || link.status==="disagreement") return link;
    const {commits,...sample} = plain;
    return {status:"replayed",...sample,...link,
      scope:"One fresh SQLite run with simulated replies. Paths refer to saved handles. External job identity and effects remain open."};
  } catch (error) {
    if (error instanceof RequestMismatch) return {status:"disagreement",error:error.message};
    return {status:"open",reason:error.message.slice(0,160)};
  }
}

export function dispatchLines(source,includeProof=true) {
  const w = source?.witness, d = source?.dispatch;
  if (source?.status!=="replayed" || !w || d?.status!=="replayed") return [];
  const tag = w.reply.split("::")[1], id = w.command.attemptId;
  const place = (path,state=w.state)=>[state,...path.slice(1)].join(".");
  const field = path=>place(path)+"."+d.field;
  const lines = [
    methodOf(w.command.kind)+" · #"+d.cancelled+" used "+field(d.closed)+". #"+id+" used "+field(d.slot)+
      ". "+tag+" #"+id+" closed "+place(d.closed)+" and cancelled #"+d.cancelled+".",
    "#"+d.again+" used "+field(d.slot)+" again, with the same arguments as #"+id+". "+tag+" #"+d.again+
      " closed that "+w.resource+" in "+place(d.carried.slot,d.carried.state)+".",
  ];
  if (same(at(w.handoff.state,d.closed),at(w.handoff.state,d.slot)))
    lines.push("The two "+w.resource+" handles had identical fields.");
  if (includeProof && d.checkedInitialPair) lines.push("Proved · If either initial "+tag+
    " commits right after launch, it closes "+place(d.closed)+" and reuses "+field(d.slot)+".");
  return lines;
}

export function printInitialPair(p,log) {
  const [operation,reply] = p.reply.split("::");
  const place = path=>path.replace(/^saved/,p.state);
  log("  "+operation+" · Proved for all fresh inputs, assuming successful commits in this order.");
  log("    The two writes take request."+p.argument+" from "+p.issued.map(s=>place(s.slot)+"."+p.field).join(" then ")+
    ". The "+p.resource+" handles are distinct even when their fields match.");
  log("    If "+reply+" for either write commits next, it closes "+place(p.closed)+
    " and queues another write using "+place(p.retained)+"."+p.field+".");
  log("    If "+reply+" for that new write commits next, it closes the "+p.resource+" carried from "+
    place(p.retained)+" to "+p.carried.replace(/^saved/,p.next)+" and enters "+p.terminal+".");
}

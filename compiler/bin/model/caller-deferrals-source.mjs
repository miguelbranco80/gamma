// Caller dispatch depends on the active tag and the event name. Check
// the executable switch independently of the source metadata. Only
// exact inert returns prove defer or ignore. Explicit handlers keep
// their separate event proofs, even a handler that merely stays.
import {CoverageError} from "./decision-coverage.mjs";
import {eventBoundary} from "./event-boundary.mjs";
import {hash,requireThat,same} from "./load.mjs";

const sorted=xs=>[...xs].sort();
const source=f=>Function.prototype.toString.call(f);
const silent=defer=>"return { nextState: state, entered: false, "+(defer?"deferred: true, ":"")+
  "emits: [], outboxCmds: [], cancelledAttempts: [], timers: [] };";
function check(ok,reason) {
  if (!ok) throw new CoverageError("Caller dispatch mismatch · "+reason);
}

// Recognize the current codegen_ts template after Node erases types.
// Never infer an ignore from a missing event case, or use a sampled
// unchanged state to classify an arbitrary handler as an ignore.
function dispatch(m,text) {
  const lines=text.split("\n"), blocks=m.source.states;
  let i=0;
  const expect=ok=>requireThat(ok,"Unsupported generated caller switch near step line "+i);
  const take=()=>lines[i++]?.trim();
  expect(take().replace(/\s/g,"")==="step(state,event,allocAttemptId,nowMs,ctx){");
  expect(take()==="state = $snapshotValue(state);" &&
    take()==="ctx = $snapshotValue(ctx); nowMs = $snapshotValue(nowMs);");
  while (lines[i]?.startsWith("    const g$")) {
    const match=/^const (g\$\w+) = ctx\.\w+;$/.exec(take());
    expect(match && take()==="void "+match[1]+";");
  }
  expect(take()==='$values.check("Instant", nowMs, "now");');
  for (const name of ["emits","outboxCmds","cancelledAttempts"])
    expect(take().replace(/\s/g,"")==="const"+name+"=[];");
  expect(take()==="switch (state.tag) {");
  const labels=new Set([...m.inputs.events,...m.inputs.timers,...m.inputs.replies]);
  const result=new Map(), comment=n=>"// "+m.source.file+":"+n;
  for (const [state,block] of Object.entries(blocks)) {
    expect(take()===comment(block.line) && take()==='case "'+state+'": {');
    if (lines[i]?.startsWith("        const ")) expect(/^const (?:g\$\w+|self) = state\.value;$/.test(take()));
    expect(take()==="switch (event.kind) {");
    const found=new Map();
    while (lines[i]!=="          default:") {
      const marker=lines[i]?.startsWith("          // ")?take():undefined;
      const events=[];
      for (let k;(k=/^          case "([\w.:]+)":$/.exec(lines[i]));i++) events.push(k[1]);
      expect(events.length);
      const body=take();
      let kind;
      if (body==="{") {
        kind="handler";
        // Handler semantics belong to the decision projection. Skip
        // only the indented block, never a sibling label or return.
        while (lines[i]?.startsWith("            ")) i++;
        expect(lines[i++]==="          }");
      } else {
        expect(!marker && (body===silent(true) || body===silent(false)));
        kind=body===silent(true)?"defer":"ignore";
      }
      for (const event of events) {
        const here=state+" + "+event, on=Object.hasOwn(block.on,event);
        // Each declaration of a shared alarm can add a silent label
        // elsewhere. No caller can have a second dispatch case.
        const repeatedTimer=m.inputs.timers.has(event) && kind==="ignore" && found.get(event)==="ignore";
        check(labels.has(event) && (!found.has(event) || repeatedTimer),here+" is unknown or repeated");
        check(on===(kind==="handler") && (!on || marker===comment(block.on[event])) &&
          block.defer.includes(event)===(kind==="defer"),here);
        found.set(event,kind);
      }
    }
    check(found.size===labels.size,"missing input in "+state);
    result.set(state,found);
    i++;
    expect(take()==='throw new Error(`Unhandled event ${event.kind} in state '+state+'`);' && take()==="}" && take()==="}");
  }
  for (const state of m.terminalTags) expect(take()==='case "'+state+'":');
  if (m.terminalTags.size) expect(take()===silent(false));
  expect(take()==="}" && take()==="}" && i===lines.length);
  return result;
}

export function deferralInventory(plan,p,fresh) {
  const m=p.machine, blocks=m.source.states, callers=plan.callers;
  requireThat(!m.local && !m.keyedReplies?.size && !plan.gaps.length,"Need a complete standalone source inventory");
  eventBoundary(p);
  const live=plan.states.filter(s=>!s.terminal).map(s=>s.tag);
  const finals=plan.states.filter(s=>s.terminal).map(s=>s.tag);
  requireThat(live.length*callers.length<=256 && plan.states.length<=96,"Caller table too large");
  const text=source(m.step);
  check(plan.digest && plan.digest===p.info.digest && p.info.digest===fresh.info.digest &&
    text===source(fresh.machine.step) && same(m.source,fresh.machine.source) && same(m.inputs,fresh.machine.inputs) &&
    same(m.terminalTags,fresh.machine.terminalTags),"different generated builds");
  check(same(sorted(live),Object.keys(blocks).sort()) && same(sorted(finals),sorted(m.terminalTags)) &&
    same(sorted([...live,...finals]),Object.keys(p.layout.states[m.version]).sort()) &&
    same(sorted(callers),sorted(m.inputs.events)) && same(sorted(callers),Object.keys(p.layout.events).sort()) &&
    callers.every(k=>!m.inputs.timers.has(k) && !m.inputs.replies.has(k)),"state or caller alphabet");
  const expected=[[null,null,m.source.init]];
  for (const [state,block] of Object.entries(blocks)) {
    check(new Set(block.defer).size===block.defer.length && block.defer.every(k=>!Object.hasOwn(block.on,k)),
      "conflicting deferral in "+state);
    for (const [event,line] of Object.entries(block.on)) expected.push([state,event,line]);
  }
  const keys=xs=>xs.map(x=>JSON.stringify(x)).sort();
  check(plan.handlers.every(h=>h.routes.length) &&
    same(keys(expected),keys(plan.handlers.map(h=>[h.from,h.event,h.line]))),"explicit handler inventory");
  const table=dispatch(m,text);
  const rows=live.flatMap(state=>callers.map(event=>{
    const kind=table.get(state).get(event);
    return {state,event,kind,...kind==="handler" && {line:blocks[state].on[event]}};
  }));
  return {live,finals,callers,rows,dispatcher:hash(text)};
}

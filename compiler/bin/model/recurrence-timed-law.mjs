// A finite trace supplies the starting point. This independent check
// concerns only the generated decision law. Each phase has exactly one
// live input, either a remote answer or a scheduled alarm.
import { inductionPlan } from "./induction.mjs";
import { independent } from "./iteration.mjs";
import { fields, hash, requireThat, same } from "./load.mjs";
import { Unsupported } from "./recover-local.mjs";
import { prefixLimits } from "./source-prefix.mjs";

const digest = data => hash(JSON.stringify(data));
const max = Number.MAX_SAFE_INTEGER;

function edge(m,context,here,next,at,token) {
  const { command,reply,timer,state } = here;
  const v = m.protocol;
  const event = timer ? { kind:timer.name, timerId:1, payload:{ at } } :
    { kind:command.kind+"::"+reply.tag, attemptId:1, claimGen:1,
      ...(reply.value !== undefined && { payload:reply.value }) };
  v.event(event);
  if (typeof token === "symbol") {
    const get = () => { throw new Unsupported("The decision reads a delivery field"); };
    for (const key of timer ? ["timerId","payload"] : ["attemptId","claimGen"])
      Object.defineProperty(event,key,{ get,enumerable:true });
  }
  let allocated = 0;
  const out = m.step(state,event,() => { allocated++; return token; },at,context);
  requireThat(!out.deferred && !out.emits.length && !out.cancelledAttempts.length && !out.transfers?.length &&
    same(out.nextState,next.state) && allocated === Number(!!next.command) &&
    same(out.outboxCmds,next.command ? [{ ...next.command,attemptId:token }] : []) &&
    same(out.timers,next.timer ? [next.timer] : []) && (!next.timer || out.entered),
    "Decision does not restore the next phase");
  if (typeof token !== "symbol") v.decision(m.version,out,context);
}

// Every step consumes its input and restores the next exact image,
// including the step back to phase zero. Clock and ID independence
// requires a whole-handler absence check. Extreme values and poisoned
// getters are additional checks on the emitted code.
export function checkTimedIteration(compiler,p,proof) {
  const { digest:expected,...data } = proof;
  const { context,word } = data, { machine:m } = p, v = m.protocol;
  requireThat(data.schema === "timed" && data.program === p.info.digest && digest(data) === expected &&
    !m.local && Array.isArray(word) && word.length < prefixLimits.steps && word.some(s=>s.timer) && word.some(s=>s.command),
    "Changed or unsupported timed cycle");
  const plan = inductionPlan(compiler,p.info.file,data.program);
  v.context(context);
  const edges = word.map((here,i) => {
    const { state,command,reply,timer } = here, from = state.tag;
    fields(here,timer ? ["state","timer"] : ["state","command","reply"]);
    v.state(m.version,state);
    requireThat(!m.terminalTags.has(from),"Terminal phase");
    const event = timer ? timer.name : command.kind+"::"+reply.tag;
    const line = independent(plan,m,from,event);
    if (timer) {
      fields(timer,["name","delayMs"]);
      requireThat(Number.isSafeInteger(timer.delayMs) && timer.delayMs > 0 &&
        plan.timers.some(t=>t.state === from && t.event === event && t.delayMs === timer.delayMs),
        "Different relative timer");
    } else {
      if (command.safeUntilMs != null) throw new Unsupported("Dispatch can reach a cutoff");
      requireThat(!Object.hasOwn(command,"attemptId") && m.inputs.replies.has(event) &&
        !["TimedOut","Expired","UncertainCrash"].includes(reply.tag),"Expected an ordinary service answer");
      v.command({ ...command,attemptId:1 },context);
      v.reply(command.kind,reply);
      v.exchange(command.kind,command.payload,context,reply);
    }
    const next = word[(i+1)%word.length];
    const first = timer?.delayMs ?? 0, last = max-(next.timer?.delayMs ?? 0);
    requireThat(first <= last,"Unrepresentable timer schedule");
    for (const [at,id] of [[first,2],[last,max],[first,Symbol("fresh")]]) edge(m,context,here,next,at,id);
    return { from,event,line,to:next.state.tag };
  });
  requireThat(digest(data) === expected,"Changed timed cycle data");
  return edges;
}

export function timedIteration(compiler,p,path,{start,period}) {
  try {
    const context = path[start].frame.context;
    const word = path.slice(start,start+period).map(({frame:f},i) => {
      requireThat(same(f.context,context) && !f.waiting && !f.deferred.length &&
        f.pending.length+f.timers.length === 1,"Expected one live input");
      const [t] = f.timers;
      if (t) return { state:f.state,timer:{ name:t.name,delayMs:t.due-f.now } };
      const [{ attemptId,...command }] = f.pending;
      return { state:f.state,command,reply:path[start+i+1].reply };
    });
    const data = { schema:"timed",program:p.info.digest,context,word };
    const proof = JSON.parse(JSON.stringify({ ...data,digest:digest(data) }));
    requireThat(same(data.word,proof.word) && same(context,proof.context),"Changed decision data");
    return { status:"proved", edges:checkTimedIteration(compiler,p,proof), proof,
      scope:"The generated decisions restore this cycle for any finite number of turns that fit the clock and counters.",
      conditions:[
        "Start at the shown state with only the shown work. Supply these exact replies immediately and fire each timer at its due time.",
        "Trust lowering, checked pure functions and generated decisions. Use fresh IDs with no competing inputs or failures.",
        "This does not establish provider behavior, scheduling, available resources or an infinite physical execution.",
      ] };
  } catch (e) { return { status:e instanceof Unsupported ? "open" : "unverified", reason:e.message }; }
}

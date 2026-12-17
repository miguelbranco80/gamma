// One sufficient caller action, quantified over *all* valid saved data
// and startup arguments in its tag. A refusal, arithmetic trap, missing
// branch or different outcome defeats the same candidate.
import {branchPolicy,unsafeSites} from "./caller-strategy-branches.mjs";
import {callerInput,callerPins,callerValues,destination} from "./caller-strategy-inputs.mjs";
import {strategyInventory} from "./caller-strategy-inventory.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {linkedRequest} from "./event-admission.mjs";
import {layoutCheck} from "./event-options.mjs";
import {requestPins} from "./event-requests.mjs";
import {guardCoverage} from "./guard-evidence.mjs";
import {cells} from "./guard-terms.mjs";
import {and,or} from "./induction-logic.mjs";
import {requireThat,same} from "./load.mjs";
import {query} from "./reply-result.mjs";
import {solve} from "./source-prefix.mjs";

const max=Number.MAX_SAFE_INTEGER, min=Number.MIN_SAFE_INTEGER;
const num=n=>n<0?"(- "+-n+")":String(n);
const not=t=>"(not "+t+")";
const run=script=>solve(script,{bytes:8<<20},3000).split("\n");

export function discharge(p,plan,h,index,requests,branch=false,region) {
  const r=h.routes[index], state=h.from, {event}=h, m=p.machine;
  requireThat(r && m.inputs.events.has(event) && !m.inputs.timers.has(event) &&
    m.source.states[state].on[event]===h.line && h.ambient?.bind===null && h.ambient.cancel===null &&
    h.domain && h.valid && h.vars.now && h.routes.every(a=>a.when) && h.routes.length<=16,
    "Incomplete caller decision or explicit attempt control");
  const {target,invalid}=destination(p,plan,h,r);
  const timer=r.entered && plan.entryTimers.find(t=>t.state===r.to);
  if (timer) requireThat(Number.isSafeInteger(timer.delayMs) && timer.delayMs>=0 &&
    m.source.states[r.to].timer===timer.event && m.inputs.timers.has(timer.event),"Unknown timer");
  const work=!!timer || !!r.sends.length;
  requireThat((r.to!==state || work) && !(target.terminal && work),"No single distinct exit");
  const effect={to:r.to,entered:r.entered,kind:target.terminal?"terminal":work?"work":"move",
    requests:r.sends.map(s=>({operation:s.operation,kind:s.kind,line:s.line})),
    ...timer && {timer:{event:timer.event,delayMs:timer.delayMs}}};
  const checks=r.sends.length?requests():[];
  if (r.sends.length) guardCoverage([p,p],checks,{allRequests:true});
  const strings=[...new Set([...plan.strings,...(plan.snapshots?.strings??[]),...checks.flatMap(c=>c.query?.strings??[])])];
  const context=cells("context",plan.context,h.vars);
  const parts=r.sends.map((s,i)=>{
    layoutCheck(p.layout,s,{sent:p.layout.operations[s.operation].payload},true);
    requireThat(s.when==="true" && s.timeout && s.safeUntil===undefined &&
      !Object.hasOwn(p.layout.operations[s.operation].replies,"Expired") &&
      !Object.keys(s.slots).length && same(Object.keys(s.shape).sort(),Object.keys(s.fields).sort()),
      "Conditional, incomplete or expiring request");
    const part=linkedRequest(checks,s,context,strings,i);
    requireThat(!part.joined && context.size===Object.keys(plan.context).length &&
      new Set(part.linked).size===context.size+Object.keys(s.shape).length,"Incomplete guarded request");
    invalid.push(not("(<= 1 "+s.timeout+" 2147483647)"),part.denied);
    return part;
  });
  // Only the prefix that reaches an expression may guard its safety
  // check. Never assume the successful exit or any guard has passed.
  const violation=or([...unsafeSites(h),...invalid,...h.routes.map(a=>a===r?not(a.when):a.when)]);
  const header=plan.smt+parts.map(x=>x.header).join("");
  const values=callerValues(p,plan,h,branch,region?.when);
  const all={min,max:max-(timer?.delayMs??0)}, clocks=[all];
  if (h.ambient.clock!==null) {
    // Any saved Instant admits a nondecreasing clock at least that
    // large, including the top of the safe range. Do not silently give
    // a newly armed timer the same guarantee.
    if (all.max===max) for (const [waitFor,t] of Object.entries(h.shape))
      if (t==="Instant" && /^(start|saved)(\.|$)/.test(waitFor)) clocks.push({...all,waitFor});
    for (const lower of new Set([0,1,...plan.constants.filter(Number.isSafeInteger)
      .flatMap(n=>[n,n+1]).filter(Number.isSafeInteger).slice(0,16)]))
      if (lower<=all.max) clocks.push({...all,min:lower});
  }
  function goal(choice,clock) {
    // In a partition only the per-exit consequences use r.when.
    // branchPolicy checks totality and all earlier sites independently.
    const base=and([h.domain,h.valid,...region?[region.goal]:[],...branch?[r.when]:[],...callerPins(h,choice,strings),
      "(<= "+(clock.waitFor?h.vars[clock.waitFor]:num(clock.min))+" "+h.vars.now+" "+num(clock.max)+")"]);
    // The input validator must never hide an overflowing assignment.
    // Check the proposed neighbour before assuming any caller value.
    const overflow=choice.filter(v=>v.shift).map(({field,from,shift})=>{
      const x=h.vars[from], lo=h.shape[field]==="Nat"?"0":num(min);
      const fits=t=>"(<= "+lo+" "+t+" "+max+")";
      return and([region.goal,fits(x),not(fits("(+ "+x+" "+num(shift)+")"))]);
    });
    const bad=and([base,violation]);
    return {base,failure:overflow.length?or([bad,...overflow]):bad};
  }
  // Query several synthesised policies at once. The released proof
  // below is regenerated separately using only the winning assignment.
  function discover(available) {
    for (const clock of clocks.slice(0,24)) {
      if (!values.length) continue;
      requireThat(available(),"Caller search budget");
      const candidates=values.map(v=>goal(v,clock));
      const answers=run(header+candidates.map(q=>query(q.base)+query(q.failure)).join(""));
      requireThat(answers.length===values.length*2 && answers.every(a=>a==="sat" || a==="unsat"),
        "Incomplete caller search");
      const first=values.findIndex((_,i)=>answers[2*i]==="sat" && answers[2*i+1]==="unsat");
      if (first>=0) return {state,event,line:h.line,index,values:values[first],clock,effect};
    }
  }
  function certificate(rule,example) {
    const {before,after,inputs,commands}=example, input=inputs.at(-1);
    requireThat(rule.line===h.line && same(rule.effect,effect) &&
      values.some(v=>same(v,rule.values)) && clocks.some(c=>same(c,rule.clock)),
      "Different policy, timing or consequence");
    check(before.state.tag===state && after.tag===r.to && same(input,callerInput(rule,before,input.atMs)) &&
      same(example.timers,timer?[{name:timer.event,due:input.atMs+timer.delayMs}]:[]) &&
      commands.length===r.sends.length && commands.every((c,i)=>c.status==="Pending" &&
        c.kind===r.sends[i].operation && c.readonly===(r.sends[i].kind==="read")),
      "Caller replay differs from policy");
    const {base,failure}=goal(rule.values,rule.clock);
    const prior=requestPins(h,{inputs,context:before.context,prior:before.state,commands},strings,r.sends);
    const saved=requestPins({vars:r.updates,slots:target.slots},{inputs,prior:after},strings);
    const sample=and([base,r.when,prior.all,saved.all,...parts.map(x=>x.condition)]);
    const script="; "+plan.digest+" · "+state+" + "+event+" L"+h.line+"\n"+
      "; "+JSON.stringify({rule,vars:h.vars,strings})+"\n"+header+
      "; Valid input. Any trap, refusal or different decision? Independent committed example.\n"+
      query(base)+query(failure)+query(sample);
    return {script,expected:["sat","unsat","sat"]};
  }
  function permits(choice) {
    const {base,failure}=goal(choice,all);
    return same(run(header+query(base)+query(failure)),["sat","unsat"]);
  }
  return {discover,certificate,permits,effect};
}

export function strategyProof(p,plan,requests) {
  const table=strategyInventory(plan,p);
  // Bound attempted groups of inputs, not wall time between solvers.
  // A busy host must not silently skip all the later alternatives.
  // Every individual solver invocation keeps its byte and time limits.
  let remaining=128;
  function available() {
    if (!remaining) return false;
    remaining--;
    return true;
  }
  const branches=h=>branchPolicy(p,plan,h,i=>discharge(p,plan,h,i,requests,true));
  function propose(state,gaps) {
    const orders=[];
    for (const h of plan.handlers) if (h.from===state && table.callers.includes(h.event))
      for (const [index,r] of h.routes.entries()) {
        const work=r.sends.length || r.entered && plan.entryTimers.some(t=>t.state===r.to);
        if (state===r.to && !work) continue;
        orders.push({h,index,priority:table.finals.includes(r.to)?0:work?1:2});
      }
    for (const {h,index} of orders.sort((a,b)=>a.priority-b.priority).slice(0,16)) {
      try {
        const rule=discharge(p,plan,h,index,requests).discover(available);
        if (rule) return rule;
      } catch (e) { gaps.add(e.message.slice(0,140)); }
    }
    for (const h of new Set(orders.map(o=>o.h))) if (h.routes.length>1 && remaining>0) {
      try {
        const rule=branches(h).discover(available);
        if (rule) return rule;
      } catch (e) { gaps.add(e.message.slice(0,140)); }
    }
  }
  function certificate(rule,example) {
    const h=plan.handlers.find(a=>a.from===rule.state && a.event===rule.event);
    requireThat(h,"Missing caller handler");
    if (rule.effect.kind==="choice") return branches(h).certificate(rule,example);
    return discharge(p,plan,h,rule.index,requests).certificate(rule,example);
  }
  return {propose,certificate,notifications:table.notifications};
}

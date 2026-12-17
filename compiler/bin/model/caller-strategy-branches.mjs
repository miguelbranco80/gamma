// A caller can force an exit without choosing a unique destination.
// Prove safety before branching, then prove and replay every live exit
// under the same constructive assignment to the caller's fields.
import {callerInput,callerPins,callerValues} from "./caller-strategy-inputs.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {requestPins} from "./event-requests.mjs";
import {and,or} from "./induction-logic.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat,same} from "./load.mjs";
import {once,query} from "./reply-result.mjs";
import {solve} from "./source-prefix.mjs";

const clock=Object.freeze({min:Number.MIN_SAFE_INTEGER,max:Number.MAX_SAFE_INTEGER});
const not=x=>"(not "+x+")";
function ask(header,terms) {
  const answers=solve(header+terms.map(query).join(""),{bytes:8<<20},2500).split("\n");
  requireThat(answers.length===terms.length && answers.every(x=>x==="sat" || x==="unsat"),
    "Incomplete caller branch search");
  return answers;
}

export function unsafeSites(h) {
  return h.sites.map(s=>{
    requireThat(s.when,"Missing evaluation path");
    return and([s.when,s.safe && !s.text?not(s.safe):"true"]);
  });
}

// A particular equality can be allowed by the wire types but impossible
// in this state. Check each proposed exclusion on every inbound edge.
// Assume the same exclusion only on a self-loop. An ignored input or
// a rolled back decision cannot change either stored value.
const different=({left,right},vars)=>"(distinct "+vars[left]+" "+vars[right]+")";
function exclusions(plan,state) {
  const {shape}=plan.states.find(s=>s.tag===state);
  const keys=Object.keys(shape).slice(0,10);
  const incoming=plan.handlers.flatMap(h=>h.routes.filter(r=>r.to===state).map(r=>({h,r})));
  const items=[];
  for (const [i,left] of keys.entries()) for (const right of keys.slice(i+1)) {
    if (shape[left]!==shape[right]) continue;
    const fact={left,right}, has=v=>v[left] && v[right];
    if (!incoming.length || !incoming.every(({h,r})=>has(r.updates) && (h.from!==state || has(h.vars)))) continue;
    const bad=or(incoming.map(({h,r})=>and([h.domain,r.when,h.from===state?different(fact,h.vars):"true",
      not(different(fact,r.updates))])));
    items.push({fact,bad});
  }
  if (!items.length) return [];
  const answers=ask(plan.smt,items.map(x=>x.bad));
  return items.filter((_,i)=>answers[i]==="unsat");
}

// A short explanation for a pair of exits, when one of them is exactly
// a difference test over saved numbers. The independent coverage query
// below checks the proposed equivalence on the entire policy domain.
function mismatch(h,{left,right,moreThan,index}) {
  const a=h.vars[left], b=h.vars[right];
  const exceeds="(or (> "+a+" (+ "+b+" "+moreThan+")) (> "+b+" (+ "+a+" "+moreThan+")))";
  return "(distinct "+h.routes[index].when+" "+exceeds+")";
}

function explain(plan,h,base,facts,active) {
  if (active.length!==2) return;
  const choices=[];
  for (const pair of facts) if (["Int","Nat"].includes(h.shape[pair.left]))
    for (const moreThan of plan.constants.filter(n=>Number.isSafeInteger(n) && n>=0).slice(0,8))
      for (const index of active) if (choices.length<64) choices.push({...pair,moreThan,index});
  if (choices.length) {
    const answers=ask(plan.smt,choices.map(c=>and([base,mismatch(h,c)])));
    return choices[answers.indexOf("unsat")];
  }
}

export function branchPolicy(p,plan,h,prepare) {
  const {from:state,event,line,routes}=h;
  requireThat(h.ambient?.clock===null && routes.length>1 && routes.length<=16 &&
    routes.every(r=>r.when && (!r.entered || !plan.entryTimers.some(t=>t.state===r.to))),
    "Need an untimed caller partition");
  const choices=callerValues(p,plan,h,true).slice(0,24), excluded=exclusions(plan,state);
  const facts=excluded.map(x=>x.fact);
  const errors=unsafeSites(h), conditions=routes.map(r=>r.when);
  function domain(values) {
    return and([h.domain,h.valid,...facts.map(f=>different(f,h.vars)),...callerPins(h,values,[...plan.strings])]);
  }
  function discover(until) {
    for (const values of choices) {
      requireThat(performance.now()<until,"Caller branch budget");
      const base=domain(values);
      const checks=[and([base,or([...errors,not(once(conditions))])]),...conditions.map(t=>and([base,t]))];
      const [bad,...hits]=ask(plan.smt,checks);
      const active=routes.flatMap((r,i)=>hits[i]==="sat"?[i]:[]);
      if (bad!=="unsat" || active.length<2 || active.length>4 ||
          active.some(i=>!routes[i].sends.length && !p.machine.terminalTags.has(routes[i].to))) continue;
      const branches=active.map(index=>({index,part:prepare(index)}));
      if (!branches.every(b=>b.part.permits(values))) continue;
      const options=branches.map(({index,part})=>({index,effect:part.effect}));
      const difference=explain(plan,h,base,facts,active);
      return {state,event,line,values,clock:{...clock},facts,effect:{kind:"choice",options,...difference && {difference}}};
    }
  }
  function certificate(rule,example) {
    const {options,difference}=rule.effect, samples=[example,...(example.additional??[])];
    requireThat(rule.line===line && same(rule.clock,clock) && same(rule.facts,facts) &&
      choices.some(v=>same(v,rule.values)) && options.length>=2 && options.length<=4 &&
      options.length===samples.length && new Set(options.map(o=>o.index)).size===options.length,
      "Changed caller partition");
    const base=domain(rule.values), act=options.map(o=>routes[o.index].when);
    const checks=[...errors,not(once(conditions)),not(or(act))];
    if (difference) {
      const {left,right,moreThan,index}=difference;
      requireThat(options.length===2 && options.some(o=>o.index===index) &&
        facts.some(f=>f.left===left && f.right===right) && ["Int","Nat"].includes(h.shape[left]) &&
        Number.isSafeInteger(moreThan) && moreThan>=0,"Unsupported difference explanation");
      checks.push(mismatch(h,difference));
    }
    const failure=and([base,or(checks)]);
    const expected=[];
    let script=plan.smt+"; "+state+" + "+event+" · "+JSON.stringify({facts,values:rule.values,difference})+"\n";
    if (facts.length) {
      script+="; Can any incoming edge violate a saved inequality?\n"+query(or(excluded.map(x=>x.bad)));
      expected.push("unsat");
    }
    script+="; Inhabited policy. Any evaluation fault, missing or overlapping exit, or wrong explanation?\n"+
      query(base)+query(failure);
    expected.push("sat","unsat");
    for (const [i,option] of options.entries()) {
      requireThat(samples[i].index===option.index && ["terminal","work"].includes(option.effect.kind),
        "Missing committed caller alternative");
      const saved=samples[i].before.state.value;
      check(facts.every(({left,right})=>observed({saved},left)!==observed({saved},right)),
        "Reached an excluded equality before a caller alternative");
      const part=prepare(option.index).certificate({...rule,...option},samples[i]);
      script+="\n(reset)\n"+part.script;
      expected.push(...part.expected);
    }
    return {script,expected};
  }
  return {discover,certificate};
}

// Each alternative needs its own new idle prefix. Use projected values
// to guide search. Recheck the proposed exit against all concrete inputs
// before comparing the generated decision and SQLite with the policy.
export function branchTarget(plan,rule,option) {
  const h=plan.handlers.find(h=>h.from===rule.state && h.event===rule.event);
  const strings=[...plan.strings];
  const goal=and([h.routes[option.index].when,...callerPins(h,rule.values,strings)]);
  return {plan:{...plan,strings},goal,chain:{rules:[{...rule,...option}],clock},eligible(frame) {
    const input=callerInput(rule,frame,frame.now);
    const prior=requestPins(h,{inputs:[input],context:frame.context,prior:frame.state},[...strings]);
    return ask(plan.smt,[and([h.domain,h.valid,goal,prior.decision])])[0]==="sat";
  }};
}

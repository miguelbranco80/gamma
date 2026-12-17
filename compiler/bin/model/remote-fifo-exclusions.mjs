// Mark any occurrence of the selected reply on a fresh instance.
// Before it, include every decision, even a timer, a stay or an earlier
// copy of the reply. After it, allow every finite word of the original
// deferred kinds. Ignore and defer preserve the state and start context.
import {checkEarly as check} from "./early-input-run.mjs";
import {inductRelations,relationCandidates,relationCertificate} from "./induction.mjs";
import {and} from "./induction-logic.mjs";
import {inspectFact} from "./invariant-samples.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {checkClock,clockAnswers,sameClockProof} from "./remote-same-clock.mjs";

const scope="Fresh starts with this program only. Excludes migration, imported, restored or replaced state and earlier releases. Covers the matching reply and every prefix of caller replay in its transaction.";
const replay=tag=>"replay/"+tag;
const scalar=shape=>Object.fromEntries(Object.entries(shape).filter(([k])=>!k.includes("#")));
const destinations=goals=>[...new Set(goals.map(g=>g.tag))];

function history(plan,claim) {
  requireThat(claim.fifo.mixed && !claim.peer && !plan.gaps.length &&
    plan.handlers.some(h=>h.from===claim.state && h.event===claim.event && h.routes.length),
    "Incomplete FIFO induction plan");
  const model={header:plan.smt,states:new Map(),steps:[],rules:[],operations:[]};
  const context=scalar(plan.context), shapes=new Map(plan.states.map(s=>[s.tag,scalar(s.shape)]));
  const literals=plan.constants.filter(Number.isSafeInteger).slice(0,16);
  const numbers=[...new Set([0,1,...literals.flatMap(n=>[n-1,n,n+1]).filter(Number.isSafeInteger)])];
  for (const [name,shape] of shapes) for (const tag of [name,replay(name)]) {
    const facts=relationCandidates(context,shape,[],numbers);
    model.states.set(tag,{tag,excluded:true,facts});
  }
  requireThat(model.states.size===2*plan.states.length,"Ambiguous FIFO induction states");
  for (const h of plan.handlers) {
    const pre=h.vars, fields={...context,...shapes.get(h.from)};
    // Missing terms on the left of an implication could make it vacuous.
    // A missing update on the right instead invalidates that candidate.
    requireThat(h.domain && (h.from===null || shapes.has(h.from)) &&
      Object.keys(fields).every(k=>Object.hasOwn(pre,k) && pre[k]),"Missing FIFO induction inputs");
    const start=Object.fromEntries(Object.keys(context).map(k=>[k,pre[k]]));
    for (const r of h.routes) {
      requireThat(r.when && shapes.has(r.to),"Incomplete FIFO induction route");
      const guard=and([h.domain,r.when]), post={...r.updates,...start};
      function add(from,to) {
        model.steps.push({id:"fifoStep"+model.steps.length,h:{from,event:h.event,vars:pre},
          r:{to,line:r.line},pre,post,guard});
      }
      add(h.from,r.to);
      if (h.from===claim.state && h.event===claim.event) add(h.from,replay(r.to));
      if (claim.fifo.possible.includes(h.event)) add(replay(h.from),replay(r.to));
    }
  }
  return model;
}

// Bind the fresh theorem, the structural inventory and the exact omitted
// goals to this reply. Keep its solver queries in the rule's archive.
function binding({state,event,line,fifo,cells},evidence) {
  return hash(JSON.stringify({state,event,line,fifo,cells,evidence}));
}

export function excludeDestinations(plan,p,claim,goals,examples) {
  const tags=destinations(goals);
  const fifoExclusions={scope,digest:plan.digest,goals,destinations:tags};
  let body;
  if (claim.fifo.mixed) {
    const model=history(plan,claim);
    const {stats,proof}=inductRelations(model);
    requireThat(tags.every(tag=>model.states.get(replay(tag))?.excluded),"No FIFO witness for "+tags.join(", "));
    body=relationCertificate(model);
    requireThat(hash(body)===proof.digest,"Different FIFO induction certificate");
    Object.assign(fifoExclusions,{states:[...model.states.values()],stats,proof});
  } else {
    const linked=sameClockProof(plan,p,claim,goals,examples);
    body=linked.body;
    fifoExclusions.clock=linked.clock;
    fifoExclusions.proof={digest:hash(body),expected:clockAnswers(linked.clock)};
  }
  const key=binding(claim,fifoExclusions);
  const script="(reset)\n; "+scope+"\n; "+claim.state+" on "+claim.event+" · "+
    (fifoExclusions.clock?"caller exclusions by reply exit":"excludes "+tags.join(", ")+" during replay")+
    "\n; FIFO evidence "+key+"\n"+body;
  return {fifoExclusions,key,script};
}

export const fifoAnswers=x=>x?.clock?clockAnswers(x.clock):["sat","unsat"];

// A linked caller proof can exclude a transition out of one receiver
// even when another reply exit goes directly to the very same tag.
export const excludedAt=(x,i)=>x?.clock ?
  x.clock.steps.find(step=>step.i===i)?.excluded??[] : x?.destinations??[];

export function checkedExclusions(row,digest) {
  const {fifoExclusions:x,claim,proof,examples,buffered}=row;
  if (!x) {
    check(claim.fresh?.fifo===undefined && proof?.fifo===undefined,"Missing FIFO exclusions");
    return [];
  }
  const expected=fifoAnswers(x);
  check(claim.fresh?.fifo===true && claim.fifo?.decision && !!x.clock===!claim.fifo.mixed &&
    !claim.peer && x.scope===scope &&
    x.digest && x.digest===digest && proof.fifo===hash(proof.digest+binding(claim,x)) &&
    same(x.proof.expected,expected) && same(proof.expected.slice(-expected.length),expected) &&
    x.goals.length && same(x.destinations,destinations(x.goals)),"Different fresh FIFO proof");
  if (x.clock) {
    checkClock(row);
    return x.destinations;
  }
  const states=new Map(x.states.map(s=>[s.tag,s]));
  check(states.size===x.states.length && x.destinations.every(tag=>states.get(replay(tag))?.excluded===true),
    "Unproved FIFO exclusion");
  // Check the final conjectures separately on real SQLite decisions,
  // including each intermediate value before a later caller changes it.
  function inspect({tag,value},start,marked) {
    const s=states.get(marked?replay(tag):tag);
    check(s && !s.excluded && s.facts.every(f=>!inspectFact({start,saved:value},f)),
      "Concrete reply or caller refutes FIFO induction");
  }
  for (const e of examples) {
    inspect(e.prior,e.context,false);
    inspect(e.state,e.context,true);
  }
  for (const t of [...buffered,...row.commit?.extended??[]]) {
    const {context}=examples[t.example];
    for (const d of t.batch.order) inspect(d.next,context,true);
    inspect(t.state,context,true);
  }
  return x.destinations;
}

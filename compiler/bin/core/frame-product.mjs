// A proposal for the first visible difference after a migration.
// Before the cut, execute the old program. Fork at a successful
// conversion of a changed frame. After it, both executions see the
// same clock and input. Only SQLite can confirm the proposed path.
import { and } from "../model/induction-logic.mjs";
import { requireThat } from "../model/load.mjs";
import { atoms,destinations,difference,priorTerm } from "../model/source-product.mjs";
import { eq,fields } from "./graph.mjs";
import { committed,goal } from "./questions.mjs";

const paired = tag=>"after/"+tag;
const slot = key=>"saved.#candidate."+key;
const saved = key=>key === "saved" || key.startsWith("saved.");

// Decimal compiler IDs have no leading zeros. One zero names a term
// of the migration predicate, two name the candidate decision.
function namespace(separate) {
  return term=>{
    const shifted = term.replace(/\b(x|t|aux)(\d+)\b/g,(_,name,n)=>name+"00"+n);
    return !separate ? shifted : shifted.replace(/\b(appendText|availableText|fitsText)\b/g,"next_$1");
  };
}

export function continuation({model:base,question:test,migration:q},next,gaps) {
  const {graph} = base, {plan} = graph;
  const current = next.graph.plan;
  const prior = destinations(plan), later = destinations(current);
  const distinct = current.strings.some((s,i)=>plan.strings[i] !== s);
  const rename = namespace(distinct);
  const {strings,translate} = atoms(current.strings,plan.strings,1024,rename);
  const move = atoms(q.strings,strings,1024).translate;
  const shared = base.shared+(distinct ? rename(next.shared) : "");
  const header = shared+base.header.slice(base.shared.length)+rename(next.header.slice(next.shared.length));
  const steps = [...base.steps], states = new Map(graph.states), timers = [...plan.timers];
  const work = new Set([q.label]), cases = [];
  const migrated = {};
  for (const {name,type,term} of q.search.fields) {
    requireThat(name === "value" || name.startsWith("value."),"Invalid migration output");
    const key = "saved"+name.slice(5);
    migrated[slot(key)] = move(term,type === "string" ? "String" : null);
  }
  for (const k of Object.keys(fields(later.get(q.label))))
    requireThat(migrated[slot(k)],"Incomplete migrated field "+k);
  for (const c of test.cases) {
    const s = c.step;
    steps.push({...s,earlier:s,r:{...s.r,to:paired(q.label)},
      guard:and([goal(test,c),priorTerm(q.search.defined)]),post:{...s.post,...migrated}});
  }

  // The two PCs stay equal until their first control disagreement.
  // Track the actual saved slots on both sides even on equal self-loops.
  let pairs = 0;
  for (const tag of work) {
    const from = paired(tag);
    const shape = {...fields(prior.get(tag))};
    for (const [k,type] of Object.entries(fields(later.get(tag)))) shape[slot(k)] = type;
    states.set(from,{tag:from,shape});
    for (const timer of plan.timers) if (timer.state === tag) timers.push({...timer,state:from});
    for (const s of base.steps) if (s.h.from === tag) for (const t of next.steps) {
      if (t.h.from !== tag || t.h.event !== s.h.event) continue;
      requireThat(++pairs <= 1024,"Paired transition budget exceeded");
      const h = {...s.h,from}, node = {...s.node,h}, parallel = {};
      const oldTypes = fields(s.h), types = fields(t.h);
      const tests = [s.guard,rename(t.guard)];
      for (const [k,v] of Object.entries(t.h.vars)) {
        const input = translate(v,types[k]);
        if (saved(k)) parallel[slot(k)] = input;
        else if (s.h.vars[k] && types[k] === oldTypes[k]) tests.push(eq(s.h.vars[k],input));
        else gaps.add("unmatched input "+k);
      }
      const a = later.get(t.r.to), b = prior.get(s.r.to);
      const step = {...s,node,h,earlier:s,parallel,guard:and(tests)};
      const d = s.r.to !== t.r.to ? {test:"true"} :
        difference(t.r,s.r,a,b,translate,gaps,{rename,includePrivate:false});
      if (d) cases.push(committed(step,d.test));
      if (s.r.to !== t.r.to || a.terminal || b.terminal || s.r.entered !== t.r.entered) continue;
      const post = {...s.post};
      for (const [k,type] of Object.entries(fields(a))) post[slot(k)] = translate(t.post[k],type);
      work.add(s.r.to);
      steps.push({...step,r:{...s.r,to:paired(s.r.to)},post});
    }
  }
  const model = {...base,shared,header,steps,graph:{...graph,states,plan:{...plan,strings,timers}}};
  return {model,question:{id:"continue/"+q.label,quantifier:"some",cases},pairs};
}

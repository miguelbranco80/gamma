// A call can change every saved number without changing their order
// or total. Start with a replay of such a move, then forget the sample
// values and check the proposed relation under every caller.
import { holds,numeric,or } from "./induction-logic.mjs";
import { observed } from "./invariant-samples.mjs";
import { hash } from "./load.mjs";

export const fields=f=>f.plus?[f.a,f.plus,f.b]:[f.a,f.b];
const read=({context,state},key)=>observed({start:context,saved:state.value},key);
const after=sample=>({context:sample.before.context,state:sample.after.state});

// Unknown updates cannot silently preserve a field. Immutable context
// comes from the original handler even when the saved value changes.
export function relationTerm(f,values,original) {
  const vars={};
  for (const key of fields(f)) {
    const source=key.startsWith("start.")?original:values;
    if (!Object.hasOwn(source,key) || !source[key]) return "false";
    vars[key]=source[key];
  }
  return holds(vars,f);
}

export function relates(f,snapshot) {
  const [x,y,z]=fields(f).map(k=>read(snapshot,k));
  if (x===undefined || typeof x!==typeof y) return false;
  if (f.plus && ![x,y,z].every(Number.isSafeInteger)) return false;
  const a=f.plus?BigInt(x)+BigInt(y):x,b=f.plus?BigInt(z):y;
  return ({"==":a===b,"!=":a!==b,"<":a<b,">":a>b,"<=":a<=b,">=":a>=b})[f.op];
}

export function* relations(plan,{snapshot},sample,disproved) {
  const shape={...snapshot.shape,...plan.context},post=after(sample);
  const keys=Object.keys(shape).filter(k=>!k.includes("#") &&
    (numeric(shape[k]) || ["String","Bool"].includes(shape[k])));
  const moves=new Set(keys.filter(k=>read(sample.before,k)!==read(post,k)));
  if (!moves.size) return;
  keys.sort((x,y)=>Number(moves.has(y))-Number(moves.has(x)));
  keys.splice(12);
  const numbers=keys.filter(k=>numeric(shape[k]));
  function* compare(terms,ordered) {
    if (!fields(terms).some(k=>moves.has(k))) return;
    for (const op of ordered?["!=","<=",">=","<",">","=="]:["!=","=="]) {
      const f={...terms,op};
      if (!disproved.has(JSON.stringify(f)) && relates(f,sample.before) && relates(f,post)) yield f;
    }
  }
  for (const [i,a] of keys.entries()) for (const b of keys.slice(i+1)) {
    const ordered=numeric(shape[a]) && numeric(shape[b]);
    if (ordered || shape[a]===shape[b]) yield* compare({a,b},ordered);
  }
  for (const [i,a] of numbers.entries()) for (const plus of numbers.slice(i+1)) {
    for (const b of numbers) if (b!==a && b!==plus) yield* compare({a,plus,b},true);
  }
}

// Check that no operand is just decoration. For each one, hold the
// others at their observed values and ask whether the projection permits
// an immediate exit. Such a model need not be a reachable checkpoint.
function fixed(f,plan,snapshot) {
  const atoms=[...plan.strings];
  return fields(f).map(key=>{
    const v=read(snapshot,key);
    if (typeof v==="string" && !atoms.includes(v)) atoms.push(v);
    const n=typeof v==="string"?atoms.indexOf(v):v;
    return {key,equal:true,term:n<0?"(- "+(-n)+")":String(n)};
  });
}

export function movingWait(plan,model,sample,disproved) {
  let {questions,ask,callers,bytes}=model;
  const candidates=[],trials=[];
  for (const f of relations(plan,model,sample,disproved)) {
    const trial=or(questions([f]).violations);
    bytes-=trial.length+64;
    if (bytes<0) break;
    candidates.push(f);
    trials.push(trial);
    if (trials.length>=96) break;
  }
  if (!trials.length) return;
  const {answers:results}=ask(trials);
  for (const [i,relation] of candidates.entries()) {
    // The failed universal query contains no sample values. Keep that
    // counterexample for the rest of this state, never across states.
    if (results[i]==="sat") {disproved.add(JSON.stringify(relation));continue;}
    const {active,violations}=questions([relation]);
    const values=fixed(relation,plan,sample.before);
    const needed=values.map(v=>questions(values.filter(x=>x!==v)).violations[0]);
    const {script,answers}=ask([...active,...needed,or(violations)],
      "; One assignment per caller (" + model.handlers.map(h=>h.event).join(", ") + "), then one possible exit per omitted operand ("+
      fields(relation).join(", ")+") (sat).\n"+
      "; Any exit, new work or broken relation from the whole class (unsat).\n");
    if (answers.at(-1)!=="unsat" || answers.slice(0,-1).includes("unsat")) continue;
    return {script,callers,relation,proof:{digest:hash(script),expected:answers},
      scope:"Applies when already idle. Dropping each field allows a modeled exit with the other operands fixed. "+
        "Other matching values or such exits may never be reached."};
  }
}

export function relationLines({tag,closed:{relation:f,sample}}) {
  const post=after(sample),details=[];
  for (const k of fields(f)) {
    const x=read(sample.before,k),y=read(post,k);
    details.push(k+" "+JSON.stringify(x)+(x===y?"":" → "+JSON.stringify(y)));
  }
  const op=f.op==="!="?"≠":f.op==="=="?"=":f.op;
  const relation=f.a+(f.plus?" + "+f.plus:"")+" "+op+" "+f.b;
  const lines=[
    "SQLite reached idle state "+tag+" with "+relation+".",
    "From any such wait, calls preserve that condition. None can leave this state, queue a request or set a timer."
  ];
  const move=sample.trace.at(-1).event+" · "+details.join(", ")+".";
  if (move.length<=126) lines.push(move);
  return lines;
}

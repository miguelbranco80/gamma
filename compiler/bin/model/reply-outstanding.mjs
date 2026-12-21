// Fresh SQLite instances begin without commands. Entry retires every
// old attempt before inserting the new ones. A matching reply retires
// its own attempt before taking a step. Stays preserve all others for
// this proof, even if an explicit cancellation actually removes one.
// If the proof relies on a reply consuming the last live attempt,
// prove uniqueness together with the saved flag's required value.
// Otherwise allow any number of siblings, even for the same operation.
// The converse is deliberately absent. Reclaiming a command or changing
// its claim generation cannot create a second outstanding command.
import { implies,not,sourceSteps } from "../core/graph.mjs";
import { inductiveStep } from "../core/preservation.mjs";
import { increment,requestLifecycle } from "../core/world.mjs";
import { isolated as query } from "../core/solver.mjs";
import {and,or} from "./induction-logic.mjs";
import {requireThat} from "./load.mjs";

function incoming(plan,state,operation) {
  const {retiring,replies}=requestLifecycle(plan);
  if (![...replies.values()].includes(operation)) return;
  return {state,operation,retiring,steps:sourceSteps(plan).filter(({r})=>r.to===state)};
}

function invariant({steps,state,operation,retiring},field,value=true,single=true) {
  const establish=[], conflicts=[];
  const matches=x=>value ? x : not(x);
  let proof="; Fresh only · live "+operation+" in "+state+" implies "+field+" = "+value+
    (single?" and at most one attempt.\n":".\n");
  for (const {h,r,guard,pre,post} of steps) {
    const enabled=r.sends.filter(s=>s.operation===operation).map(s=>s.when);
    const retires=r.entered || single && retiring(h)===operation;
    if (retires && !enabled.length) continue;
    const next=post[field];
    requireThat(h.domain && h.valid && r.when && enabled.every(Boolean) && next &&
      (retires || h.from===state && (h.slots[field]??h.shape[field])==="Bool" && h.vars[field]),
      "Incomplete attempt or flag update");
    const admitted=and([guard,h.valid]);
    const old=retires ? "false" : matches(pre[field]);
    const issue=or(enabled);
    if (enabled.length) establish.push(and([admitted,issue]));
    const unique=single ? ["(<= "+increment(r,operation,"0")+" 1)",not(and([old,issue]))] : [];
    const {at,good}=inductiveStep("true",admitted,implies(or([old,issue]),matches(next)),unique);
    conflicts.push(and([at,not(good)]));
    proof+="; "+(h.event??"init")+" at L"+h.line+" → L"+r.line+" · possible survivor "+old+
      ", new "+issue+", next flag "+next+"\n";
  }
  return proof+query(or(establish))+query(or(conflicts));
}

// First allow siblings. Only use consumption by a stay if every
// incoming route also proves at most one outstanding attempt.
export function pendingFlag(plan,h,field,run) {
  const paths=incoming(plan,h.from,h.event.split("::")[0]);
  if (!paths) return;
  for (const value of [false,true]) for (const single of [false,true]) {
    let proof;
    try { proof=invariant(paths,field,value,single); }
    catch { continue; }
    if (run(proof)==="sat\nunsat") return {proof,flag:{field,value,single}};
  }
}

export function outstanding(plan,{state,operation,hs},run) {
  const slots=plan.states.find(s=>s.tag===state)?.slots ?? {};
  const candidates=Object.keys(slots).filter(k=>/^saved(?:\.[a-zA-Z_][a-zA-Z0-9_]*)*\.#isSome$/.test(k) &&
    slots[k]==="Bool" && hs.every(h=>h.slots[k]==="Bool" && h.vars[k]));
  const paths=candidates.length && incoming(plan,state,operation);
  if (!paths) return {hs};
  for (const field of candidates.slice(0,8)) {
    let proof;
    try { proof=invariant(paths,field); }
    catch { continue; }
    if (run(proof)!=="sat\nunsat") continue;
    return {field,proof,hs:hs.map(h=>({...h,valid:and([h.valid,h.vars[field]])}))};
  }
  return {hs};
}

// Fresh SQLite instances begin without commands. Entry retires every
// old attempt before inserting the new ones. A matching reply retires
// its own attempt before taking a step. Stays preserve all others for
// this proof, even if an explicit cancellation actually removes one.
// Prove together for this operation and this state
//   * at most one live attempt
//   * if live, the saved flag is set
// The converse is deliberately absent. Reclaiming a command or changing
// its claim generation cannot create a second outstanding command.
import {and,or} from "./induction-logic.mjs";
import {requireThat} from "./load.mjs";
const no=x=>"(not "+x+")";
const query=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";

function invariant(plan,state,operation,field) {
  const establish=[], conflicts=[];
  let proof="; Fresh only · live "+operation+" in "+state+" implies "+field+" and at most one attempt.\n";
  for (const h of plan.handlers) for (const r of h.routes) {
    if (r.to!==state) continue;
    const enabled=r.sends.filter(s=>s.operation===operation).map(s=>s.when);
    const retires=r.entered || h.event?.startsWith(operation+"::");
    if (retires && !enabled.length) continue;
    const next=r.updates[field];
    requireThat(h.domain && h.valid && r.when && enabled.every(Boolean) && next &&
      (retires || h.from===state && h.slots[field]==="Bool" && h.vars[field]),
      "Incomplete attempt or flag update");
    const admitted=and([h.domain,h.valid,r.when]);
    const old=retires ? "false" : h.vars[field];
    const issue=or(enabled);
    const multiple=enabled.length<2 ? "false" :
      "(> (+ "+enabled.map(x=>"(ite "+x+" 1 0)").join(" ")+") 1)";
    if (enabled.length) establish.push(and([admitted,issue]));
    conflicts.push(and([admitted,or([multiple,and([old,issue]),and([or([old,issue]),no(next)])])]));
    proof+="; "+(h.event??"init")+" at L"+h.line+" → L"+r.line+" · possible survivor "+old+
      ", new "+issue+", next flag "+next+"\n";
  }
  return proof+query(or(establish))+query(or(conflicts));
}

export function outstanding(plan,{state,operation,hs},run) {
  const slots=plan.states.find(s=>s.tag===state)?.slots ?? {};
  const candidates=Object.keys(slots).filter(k=>/^saved(?:\.[a-zA-Z_][a-zA-Z0-9_]*)*\.#isSome$/.test(k) &&
    slots[k]==="Bool" && hs.every(h=>h.slots[k]==="Bool" && h.vars[k]));
  for (const field of candidates.slice(0,8)) {
    let proof;
    try { proof=invariant(plan,state,operation,field); }
    catch { continue; }
    if (run(proof)!=="sat\nunsat") continue;
    return {field,proof,hs:hs.map(h=>({...h,valid:and([h.valid,h.vars[field]])}))};
  }
  return {hs};
}

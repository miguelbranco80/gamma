// Select an actual occurrence on a public input channel. Activate
// constructors on that path, keeping unrelated fields valid on both sides.
import { defineValues } from "../../../runtime/src/index.ts";
import { examples } from "./sample-values.mjs";

export const rejects = e => ["RefinementError", "ContractError", "ArithmeticError", "ProtocolError"].includes(e.name);

export function channels(p, losses, bounds, gaps) {
  const { types, context, events, operations } = p.layout;
  const targets = [], names = new Map(losses.map(v => [v.name,v]));
  let visited = 0;
  function* paths(t, path, depth = 0) {
    if (!t) return;
    if (++visited > bounds.shapes || depth > bounds.nesting) { gaps.add("input shapes"); return; }
    if (typeof t === "string") {
      const check = names.get(t);
      if (check) yield { check, path, make:(_,v) => v };
      else if (Object.hasOwn(types,t)) yield* paths(types[t],path,depth+1);
      return;
    }
    const [kind,a,b] = t;
    function* inside(child, suffix, wrap) {
      for (const item of paths(child,path+suffix,depth+1))
        yield { ...item, make:(fill,v) => wrap(item.make(fill,v),fill) };
    }
    if (kind === "refined") yield* paths(a,path,depth+1);
    if (kind === "record") for (const [key,field] of Object.entries(a)) {
      yield* inside(field,"."+key,(v,fill) => {
        const { [key]:_, ...rest } = a;
        return { ...fill(["record",rest]), [key]:v };
      });
    }
    if (kind === "Option") yield* inside(a,".Some",value => ({tag:"Some",value}));
    if (kind === "variants" || kind === "Result") {
      for (const [tag,field] of Object.entries(kind === "Result" ? {Ok:a,Err:b} : a))
        yield* inside(field,"."+tag,value => ({tag,value}));
    }
    if (kind === "List" || kind === "Set") yield* inside(a,"[0]",v => [v]);
    if (kind === "Map") {
      yield* inside(a,"[0].key",(v,fill) => [[v,fill(b)]]);
      yield* inside(b,"[0].value",(v,fill) => [[fill(a),v]]);
    }
  }
  const roots = [["context", ["record",context], true], ...Object.entries(events)];
  for (const [op,spec] of Object.entries(operations)) if (["read","write"].includes(spec.mode))
    for (const [tag,shape] of Object.entries(spec.replies)) roots.push([op+"::"+tag,shape]);
  for (const [event,shape,start] of roots) for (const item of paths(shape,event)) {
    if (targets.length >= bounds.targets) { gaps.add("targets"); return targets; }
    const { name, lost } = item.check;
    targets.push({ event, start, name, value:lost.value, error:lost.after.error, message:lost.after.message,
      path:item.path, make:item.make, common:item.check.common?.value });
  }
  return targets;
}

const missing = Symbol();
export function materialize([old,next], target, { phase,cmd,shared }, prefix, bounds, gaps) {
  const reference = [cmd?.payload,prefix[0]?.init];
  const current = defineValues(next.layout.types);
  function fill(shape) {
    for (const v of examples(old,shape,bounds.payloads,reference)) {
      try { current.check(shape,v,"sibling"); return v; }
      catch (e) { if (!rejects(e)) throw e; }
    }
    throw missing;
  }
  try {
    const payload = target.make(fill,shared ? target.common : target.value);
    const atMs = prefix.at(-1)?.atMs ?? 0;
    let action, validate;
    if (phase === "context") {
      const other = Object.fromEntries(Object.entries(old.layout.args).filter(([k]) => !Object.hasOwn(old.layout.context,k)));
      if (old.key && target.path !== "context."+old.key)
        payload[old.key] = JSON.stringify(["scope","request-1"]);
      const init = { ...fill(["record",other]), ...payload };
      old.machine.protocol.arguments(init);
      action = { atMs,init };
      validate = protocol => protocol.context(payload);
    } else if (phase === "reply") {
      const reply = { tag:target.event.split("::")[1], value:payload };
      action = { atMs,pump:true,replies:[reply] };
      validate = protocol => protocol.reply(cmd.kind,reply);
    } else {
      action = { atMs,event:{ kind:target.event,payload } };
      validate = protocol => protocol.event(action.event);
    }
    validate(old.machine.protocol);
    if (shared) { validate(next.machine.protocol); return {action}; }
    try { validate(next.machine.protocol); }
    catch (e) {
      if (e.name === target.error && e.message === target.message) return { action,payload };
      if (!rejects(e)) throw e;
    }
    gaps.add("Changed scalar did not reproduce on the full input");
  } catch (e) {
    if (e === missing) gaps.add("No common sample for adjacent fields");
    else if (rejects(e)) gaps.add(shared ? "Shared start rejected" : "Old input rejected");
    else throw e;
  }
}

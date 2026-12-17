// A denominator for conditional reply checks. No sample, proof attempt,
// literal, copy or reachable-state filter decides which fields to count.
import { CoverageError } from "./decision-coverage.mjs";
import { same,wireKey } from "./load.mjs";

function check(ok,what) {
  if (!ok) throw new CoverageError("Reply inventory mismatch · "+what);
}
const pair=(a,b)=>JSON.stringify([a,b]);
const reply=event=>event?.includes("::");
const outer=ty=>Array.isArray(ty) ? ty[0] : ty;

// An option is a single public value. A conditional payload is not an
// additional field. Keep unsupported values in the denominator too.
function publicFields(schema,p) {
  const fields=[], types=new Map(schema.types), active=new Set();
  check(types.size===schema.types.length,"repeated type");
  check(same(schema.views.map(([view])=>view).sort(),Object.keys(p.views).sort()),"views");
  function visit(view,to,type) {
    function emit(unsupported) {
      fields.push({view,to,type,...(unsupported && {unsupported})});
    }
    if (["String","Int","Nat","Bool","Instant","AttemptId","Duration","Option"].includes(type)) return emit();
    if (["List","Set","Map","Result"].includes(type)) return emit("unsupported "+type);
    if (active.has(type)) return emit("recursive type");
    const shape=types.get(type), wire=p.layout.types[type];
    check(shape!==undefined && Object.hasOwn(p.layout.types,type),"missing type "+type);
    active.add(type);
    if (typeof shape==="string") {
      check(outer(wire?.[0]==="refined" ? wire[1] : wire)===shape,"alias "+type);
      visit(view,to,shape);
    } else if (shape===null) {
      check(wire[0]==="variants","variant "+type);
      emit("named variant");
    } else {
      check(wire[0]==="record" && same(shape.map(([k,t])=>[wireKey(k),t]),
        Object.entries(wire[1]).map(([k,t])=>[k,outer(t)])),"fields of "+type);
      if (!shape.length) emit("empty record");
      for (const [name,child] of shape) visit(view,[...to,name],child);
    }
    active.delete(type);
  }
  for (const [view,type] of schema.views) {
    check(typeof p.views[view]==="function","missing view "+view);
    visit(view,[],type);
  }
  return fields;
}

// Check the complete declared alphabet, including unused methods, against
// both the validator and the delivery channels. A Writer's local reply is
// an output. Only its task can receive that reply, outside the remote set.
function operations(schema,{machine:m,layout}) {
  const methods=new Map(), remote=new Set();
  let local;
  for (const op of schema.operations) {
    const {operation,mode,tags}=op, wire=layout.operations[operation];
    check(!methods.has(operation) && ["read","write","local"].includes(mode) &&
      wire?.mode===mode && tags.length && same([...tags].sort(),Object.keys(wire.replies).sort()),operation);
    if (mode==="local") {
      check(!local && tags.length===1,"local operation");
      local={operation,reply:operation+"::"+tags[0],role:schema.task ? "task" : "writer"};
    } else for (const tag of tags) remote.add(operation+"::"+tag);
    if (mode!=="local" || schema.task) methods.set(operation,op);
  }
  check(schema.operations.length===Object.values(layout.operations).filter(x=>x.mode!=="emit").length,"operations");
  check(same(remote,m.inputs.replies),"remote reply tags");
  check(local ? Object.keys(local).every(k=>m.local?.[k]===local[k]) : !m.local,"local reply");
  return methods;
}

export function replyInventory(plan,p) {
  const schema=plan.replySchema, m=p.machine, blocks=m.source.states;
  check(schema && plan.digest && plan.digest===p.info.digest,"build");
  check([schema.views,schema.types,schema.operations,schema.pending,schema.ignored].every(Array.isArray),
    "missing declarations");
  check(schema.task===(m.source.task===true) &&
    same(plan.states.map(s=>s.tag).sort(),Object.keys(p.layout.states[m.version]).sort()) &&
    same(plan.states.filter(s=>!s.terminal).map(s=>s.tag).sort(),Object.keys(blocks).sort()) &&
    same(plan.states.filter(s=>s.terminal).map(s=>s.tag).sort(),[...m.terminalTags].sort()),"states");
  const fields=publicFields(schema,p), methods=operations(schema,p);
  const groups=new Map(), explicit=new Map(), sends=new Set();
  function group(state,operation) {
    check(Object.hasOwn(blocks,state) && methods.has(operation),state+" / "+operation);
    groups.set(pair(state,operation),{state,...methods.get(operation)});
  }
  function add(state,event,handling,line) {
    const [operation,tag]=event.split("::"), key=pair(state,event);
    group(state,operation);
    check(methods.get(operation).tags.includes(tag) && !explicit.has(key),state+" / "+event);
    explicit.set(key,{handling,line});
  }
  // Enter cancels old attempts. Stay retains the same state tag. Thus
  // every fresh pending request belongs to a destination of its send.
  for (const [state,operation] of schema.pending) group(state,operation);
  for (const h of plan.handlers) for (const r of h.routes) {
    check(r.entered || h.from===r.to,"stay changes state in "+h.from);
    for (const s of r.sends) {
      check(methods.get(s.operation)?.mode===s.kind,"send "+s.operation);
      sends.add(pair(r.to,s.operation));
    }
  }
  check(same(sends,new Set(groups.keys())) && groups.size===schema.pending.length,"send destinations");
  // Also keep explicit handlers without a send, including unreachable
  // state blocks. Expand the entire declared alphabet for every group.
  for (const h of plan.handlers) if (reply(h.event)) add(h.from,h.event,"on",h.line);
  for (const [state,event,line] of schema.ignored) add(state,event,"ignore",line);
  const remaining=new Set(explicit.keys());
  for (const [state,b] of Object.entries(blocks)) {
    check(!b.defer.some(reply),"deferred reply in "+state);
    for (const event of Object.keys(b.on).filter(reply)) {
      const key=pair(state,event);
      check(remaining.delete(key) && same(explicit.get(key),{handling:"on",line:b.on[event]}),state+" on "+event);
    }
    for (const event of b.ignoreReplies??[]) {
      const key=pair(state,event);
      check(remaining.delete(key) && explicit.get(key)?.handling==="ignore",state+" ignore "+event);
    }
  }
  check(!remaining.size,"reply handlers");
  const inputs=[], gaps=fields.filter(f=>f.unsupported).map(f=>[f.view,...f.to].join(".")+" · "+f.unsupported);
  for (const {state,operation,mode,tags} of groups.values()) for (const tag of tags) {
    const event=operation+"::"+tag, handler=explicit.get(pair(state,event));
    if (!handler) gaps.push(state+" · no handler for "+event);
    inputs.push({state,operation,mode,event,tag,...(handler??{handling:"missing"})});
  }
  const rows=inputs.flatMap(input=>fields.map(field=>({...input,field})));
  return {fields,inputs,rows,gaps};
}

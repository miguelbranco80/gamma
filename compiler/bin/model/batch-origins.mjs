// Preserve where a request's values came from even when two parameters
// happen to be equal. Decisions can move and duplicate values, but every
// tracked leaf must remain a copy of a launch input or a literal.
import { same, requireThat, wireKey } from "./load.mjs";
import { Unsupported } from "./recover-local.mjs";
import { leaves } from "./whole-record.mjs";

const ordinary = reply=>reply!=="TimedOut" && reply!=="UncertainCrash";
const path = key=>key.split(".").slice(1).map(wireKey).join(".");
function need(ok,message) { if (!ok) throw new Unsupported(message); }
const bounds = {bodies:16,nodes:256,edges:2048,pairs:1024,bytes:1<<20};

function sources(plan,{layout,machine:m},control) {
  const operation = layout.operations[control.operation];
  const body = leaves(layout,operation.payload);
  const saved = new Map(Object.entries(layout.states[m.version])
    .map(([tag,type])=>[tag,type===null ? new Map() : leaves(layout,type)]));
  const shape = new Map(plan.states.map(s=>[s.tag,s.shape]));
  const argumentsOf = Object.keys(layout.args).length ? leaves(layout,["record",layout.args]) : new Map();
  function handler(h) {
    const vars = new Map();
    for (const [key,symbol] of Object.entries(h.vars)) {
      requireThat(!vars.has(symbol) && /^x\d+$/.test(symbol),"Ambiguous handler variable");
      vars.set(symbol,key);
    }
    function atom(term,type) {
      const key = vars.get(term);
      if (key) {
        const name = path(key);
        const source = key.split(".")[0];
        if (source==="saved" && saved.get(h.from)?.get(name)===type && h.shape[key]===type) return {saved:name};
        if ((source==="start" || source==="init" && h.from===null) && argumentsOf.get(name)===type &&
            h.shape[key]===type) return {from:key};
      }
      if (type==="String" && /^(0|[1-9]\d*)$/.test(term) && typeof plan.strings[term]==="string")
        return {value:plan.strings[term]};
      if (type==="Bool" && ["true","false"].includes(term)) return {value:term==="true"};
      if (["Int","Nat","Instant","Duration"].includes(type) && /^(0|[1-9]\d*|\(- [1-9]\d*\))$/.test(term)) {
        const n = Number(term.replace(/^\(- (\d+)\)$/,"-$1"));
        if (Number.isSafeInteger(n)) return {value:n};
      }
      throw new Unsupported("Expected a direct copy or literal at L"+h.line);
    }
    function record(schema,types,terms,root) {
      const fields = new Map();
      for (const [key,type] of Object.entries(types)) {
        const name = path(key);
        need(key.split(".")[0]===root && !fields.has(name) && schema.get(name)===type &&
          typeof terms[key]==="string","Missing or ambiguous field at L"+h.line);
        fields.set(name,atom(terms[key],type));
      }
      need(schema.size===fields.size,"Partial record at L"+h.line);
      return Object.fromEntries([...fields].sort(([a],[b])=>a<b ? -1 : a>b ? 1 : 0));
    }
    return h.routes.map(r=>({
      saved:record(saved.get(r.to),shape.get(r.to),r.updates,"saved"),
      sends:r.sends.map(s=>record(body,s.shape,s.fields,"sent"))
    }));
  }
  const tables = plan.handlers.map(h=>({from:h.from,event:h.event,choices:handler(h)}));
  return function action(from,reply,previous) {
    const event = from===null ? null : control.operation+"::"+reply;
    const row = tables.find(h=>h.from===from && h.event===event);
    if (!row) {
      const rule = control.handlers.find(h=>h.from===from && h.reply===reply);
      requireThat(["ignore","implicit"].includes(rule?.kind),"Missing action");
      return {saved:previous,sends:[]};
    }
    function apply(record) {
      return Object.fromEntries(Object.entries(record).map(([key,a])=>{
        if (a.saved===undefined) return [key,a];
        requireThat(Object.hasOwn(previous,a.saved),"Missing saved origin");
        return [key,previous[a.saved]];
      }));
    }
    let result;
    for (const r of row.choices) {
      const next = {saved:apply(r.saved),sends:r.sends.map(apply)};
      need(!result || same(result,next),"Different argument sources on separate branches");
      result = next;
    }
    return result;
  };
}

// A node stores references to whole symbolic bodies. Track ordinary
// answers for all sources, including values first used on a later retry.
function explore(control,action) {
  const nodes = [], bodies = [], seen = new Map();
  let edges=0, bytes=0;
  function bodyId(value) {
    const old = bodies.findIndex(b=>same(value,b));
    if (old>=0) return old;
    need(bodies.length<bounds.bodies,"Too many request sources");
    return bodies.push(value)-1;
  }
  function intern(at,saved,pending,answered) {
    const c = control.nodes[at];
    requireThat(c.pending===pending.length,"Control and argument queues differ");
    const key = JSON.stringify([at,saved,pending,answered]);
    if (seen.has(key)) return seen.get(key);
    need(nodes.length<bounds.nodes && (bytes+=Buffer.byteLength(key))<=bounds.bytes,"Origin graph budget reached");
    seen.set(key,nodes.length);
    return nodes.push({at,saved,pending,answered,steps:[]})-1;
  }
  const first = action(null,null,{});
  intern(0,first.saved,first.sends.map(bodyId),[]);
  for (const n of nodes) {
    const c = control.nodes[n.at];
    for (const step of c.steps) {
      need(++edges<=bounds.edges,"Origin edge budget reached");
      const {slot,reply} = step, id = n.pending[slot];
      const next = action(c.tag,reply,n.saved);
      const pending = [...step.keep.map(i=>n.pending[i]),...next.sends.map(bodyId)];
      const answered = ordinary(reply) && !n.answered.includes(id) ?
        [...n.answered,id].sort((a,b)=>a-b) : n.answered;
      n.steps.push({slot,reply,to:intern(step.to,next.saved,pending,answered)});
    }
  }
  const finals = nodes.filter(n=>control.nodes[n.at].done);
  const required = finals[0]?.answered.filter(id=>finals.every(n=>n.answered.includes(id))) ?? [];
  return {nodes,edges,bodies,required,endings:finals.map(n=>({tag:control.nodes[n.at].tag,answered:n.answered}))};
}

// Check the product with the actual exploration. Equal arguments may
// collapse two symbolic bodies into one launch body in that exploration.
// Different timeout values can also split one symbolic node into several.
function audit(batch,control,graph) {
  function read(value,key) {
    if (!key) return value;
    for (const part of key.split(".")) {
      requireThat(value && Object.hasOwn(value,part),"Example missing "+key);
      value = value[part];
    }
    return value;
  }
  const matches = (record,value)=>Object.entries(record).every(([key,a])=>
    same(read(value,key),a.from ? read(batch.init,path(a.from)) : a.value));
  const launched = graph.bodies.map(b=>batch.bodies.findIndex(v=>matches(b,v)));
  const seen = new Map([["0/0",[0,0]]]);
  for (const [a,b] of seen.values()) {
    need(seen.size<=bounds.pairs,"Origin audit budget reached");
    const n = graph.nodes[a], m = batch.nodes[b];
    const answers = new Set(n.answered.map(i=>launched[i]).filter(i=>i>=0));
    requireThat(control.concrete.projection[b]===n.at && matches(n.saved,m.state.value) &&
      n.pending.every((id,i)=>matches(graph.bodies[id],m.pending[i].payload)) &&
      same([...answers].sort((x,y)=>x-y),m.answered),"Argument sources disagree with the example");
    requireThat(n.steps.length===m.steps.length,"Different reply choices");
    for (const step of n.steps) {
      const next = m.steps.find(e=>e.slot===step.slot && e.reply===step.reply);
      requireThat(next,"Missing reply choice");
      seen.set(step.to+"/"+next.to,[step.to,next.to]);
    }
  }
  const pairs = [...seen.values()];
  requireThat(new Set(pairs.map(([a])=>a)).size===graph.nodes.length &&
    new Set(pairs.map(([,b])=>b)).size===batch.nodes.length,"Unmatched request origins");
  return pairs.length;
}

export function batchOrigins(p,plan,control,batch) {
  let status = "open";
  try {
    requireThat(control.status==="proved" && plan.digest && plan.digest===control.digest &&
      plan.digest===p.info.digest && plan.digest===batch.digest,"Missing queue proof or changed build");
    const action = sources(plan,p,control);
    const result = explore(control,action);
    status = "disagreement";
    const checkedPairs = audit(batch,control,result);
    return {status:"proved",digest:plan.digest,...result,checkedPairs,bounds,
      scope:"Direct argument copies and literals on successful fresh decisions, with the queue rules above. Body numbers start at zero. An ordinary reply excludes TimedOut and UncertainCrash.",
      limits:"Equal values from different inputs keep separate labels. Two uses of the same source share a label. A source identifies a value, not a unique resource. No guarantee of reaching any ending or of external effects."};
  } catch (e) {
    return {status:e instanceof Unsupported ? "unsupported" : status,reason:e.message.slice(0,200)};
  }
}

export function requiredAnswers(control) {
  const g = control?.origins;
  if (g?.status!=="proved") return [];
  const endings = new Set(g.endings.map(e=>e.tag));
  const at = endings.size===1 ? [...endings][0] : "a terminal state";
  const replies = control.tags.filter(ordinary);
  return g.required.map(id=>{
    const fields = Object.entries(g.bodies[id]).map(([key,a])=>
      a.from ? key+" from "+a.from : key+" = "+JSON.stringify(a.value));
    const answer = replies.length===1 ? replies[0] : "an ordinary reply";
    return "Every fresh run reaching "+at+" received "+answer+" for a request with "+fields.join(", ")+".";
  });
}

// Each launch allocation gets its own number, even if every field is equal.
// A queue position carries the object that supplied the request argument.
// It need not be the one consumed by the handler for that position.
import { compile, requireThat, same } from "./load.mjs";
import { replayHandleLoss } from "./batch-idle.mjs";
import { handleAnswers } from "./handle-answers.mjs";
import { observe } from "./ownership-probe.mjs";
import { Unsupported } from "./recover-local.mjs";

const bounds = {nodes:256,edges:2048,bytes:1<<20};
function need(ok,reason) { if (!ok) throw new Unsupported(reason); }
const initial = n=>Object.fromEntries(Array.from({length:n},(_,i)=>["new."+(i+1),i]));

function table(control,{reply,rows}) {
  const ordinary = control.tags.filter(t=>!["TimedOut","UncertainCrash"].includes(t));
  need(ordinary.length===1 && control.operation+"::"+ordinary[0]===reply &&
    control.handlers.every(h=>h.kind==="on"),"Expected explicit handlers and one ordinary closing reply");
  const unseen = new Set(rows);
  const find = (from="",tag)=>rows.find(r=>r.from===from && r.event===(tag ? control.operation+"::"+tag : ""));
  for (const h of [control.initial,...control.handlers]) {
    const r = find(h.from,h.reply);
    requireThat(r && unseen.delete(r) && r.to===h.to && r.entered===h.entered &&
      h.routes===1 && r.sends.length===h.sends && r.closes.length===Number(r.event===reply),
      "Different handler or effects in the handle projection");
  }
  requireThat(!unseen.size,"Extra handle transfers");
  return find;
}

function explore(control,find,count) {
  const nodes = [], seen = new Map();
  let edges=0, bytes=0;
  function commit(at,row,inputs,pending=[],history=[],answer) {
    // Every old handle must occur exactly once in the next snapshot or
    // the actual list of closes. Terminal rows have no saved slots.
    const consumed = [...Object.values(row.saved),...row.closes.map(c=>c.source)].sort();
    requireThat(same(consumed,Object.keys(inputs).sort()),"Missing or duplicated handle at "+row.to);
    const saved = Object.fromEntries(Object.entries(row.saved).map(([k,src])=>[k,inputs[src]]));
    for (const s of row.sends) {
      need(Object.hasOwn(inputs,s.source),"Expected a direct handle read at L"+s.line);
      pending.push(inputs[s.source]);
    }
    for (const c of row.closes) history=[...history,{answer,closed:inputs[c.source]}];
    const node = control.nodes[at];
    requireThat(node.pending===pending.length && (!node.done || history.length===count),
      "Different queue or unclosed terminal handle");
    const key = JSON.stringify([at,saved,pending,history]);
    if (seen.has(key)) return seen.get(key);
    need(nodes.length<bounds.nodes && (bytes+=Buffer.byteLength(key))<=bounds.bytes,"Handle graph budget reached");
    seen.set(key,nodes.length);
    return nodes.push({at,saved,pending,history,steps:[]})-1;
  }
  commit(0,find(),initial(count));
  for (const n of nodes) {
    const c = control.nodes[n.at];
    for (const {slot,reply,to,keep} of c.steps) {
      need(++edges<=bounds.edges,"Handle edge budget reached");
      const row = find(c.tag,reply);
      const next = commit(to,row,n.saved,keep.map(i=>n.pending[i]),n.history,n.pending[slot]);
      n.steps.push({slot,reply,to:next});
    }
  }
  const endings = nodes.filter(n=>control.nodes[n.at].done).map(n=>({tag:control.nodes[n.at].tag,history:n.history}));
  const slots = Object.keys(nodes[0].saved).sort((a,b)=>nodes[0].saved[a]-nodes[0].saved[b]);
  const must = match=>slots.flatMap((_,i)=>endings.length &&
    endings.every(e=>e.history.some(h=>h.answer===i && (!match || h.closed===i))) ? [i] : []);
  return {slots,nodes,edges,endings,required:must(false),matched:must(true)};
}

// Compare every concrete transfer with the private observer. Within one
// decision compare references, accounting for validated defensive copies.
// Across decisions only the saved position survives a round trip.
function audit(build,batch,find) {
  const { $fieldSources, $releases, $recordSites, $batchMoves:{resource,sites,allocations} } = build.observed;
  requireThat(sites?.length===allocations && sites.every(({index,line},i)=>
    Number.isSafeInteger(index) && index>=0 && (!i || index>sites[i-1].index) &&
    Number.isSafeInteger(line) && line>0),"Missing or unordered handle constructors");
  const name = Object.keys(build.bindings).find(k=>k.endsWith("Machine") && build.bindings[k]?.protocol);
  const records = [], m = observe({observed:build.observed[name],closes:$releases},records);
  const ctx = m.extractContext(batch.init);
  function inspect({before,event,step:d,copies,closes},row,next,id) {
    requireThat((event?.kind??"")===row.event && (before?.tag??"")===row.from,"Unexpected handle input");
    const original = v=>copies.get(v) ?? v;
    const read = (value,path)=>path==="saved" ? value : value[path.slice("saved.".length)];
    const source = new Map();
    for (const [slot,key] of Object.entries(row.saved)) {
      const value = original(read(d.nextState.value,slot));
      requireThat(value && typeof value==="object","Absent handle in "+slot);
      if (before) requireThat(value===read(before.value,key),"Changed handle in "+slot);
      else {
        const site = sites[Number(key.slice(4))-1];
        requireThat(site && same($recordSites.get(value),{resource,...site}),"Different constructor for "+slot);
        source.set(key,value);
      }
    }
    requireThat(new Set(source.values()).size===source.size,"Repeated launch object");
    const holder = key=>before ? read(before.value,key) : source.get(key);
    requireThat(d.entered===row.entered && same(d.nextState,next.state) && closes.length===row.closes.length &&
      d.outboxCmds.length===row.sends.length,"Different observed handle decision");
    for (const [i,c] of row.closes.entries()) {
      const actual = closes[i];
      requireThat(actual.state===before?.tag && same(actual.event,event) &&
        actual.line===c.line && actual.ordinal===c.ordinal && original(actual.handle)===holder(c.source),
        "Different handle closed at L"+c.line);
    }
    for (const [i,s] of row.sends.entries()) {
      const command = d.outboxCmds[i], info = $fieldSources.get(command), field = info?.fields[0];
      const {attemptId,...body} = command;
      requireThat(command.kind===batch.operation && attemptId===id-row.sends.length+i+1 &&
        same(body,next.pending[next.pending.length-row.sends.length+i]) &&
        info?.line===s.line && info.fields.length===1 && field.argument===s.argument && field.field===s.field &&
        original(field.holder)===holder(s.source) && same(command.payload[s.argument],field.holder[s.field]),
        "Different request handle at L"+s.line);
    }
  }
  function check(before,reply,next) {
    const row = find(before?.state.tag,reply);
    let id = before?.pending.length ?? 0;
    const alloc = ()=>++id;
    if (before) m.step(before.state,{kind:row.event},alloc,0,ctx);
    else m.init(batch.init,alloc,0,ctx);
    inspect(records.pop(),row,next,id);
  }
  check(null,null,batch.nodes[0]);
  for (const n of batch.nodes) for (const s of n.steps) check(n,s.reply,batch.nodes[s.to]);
  // The second SQLite run captures actual saved objects, attempt IDs and
  // all steps of a restart. Compare each input before following references.
  function verify(path,trace) {
    requireThat(records.length===trace.length && records.length===path.length+1,"Different count of observed steps");
    let previous, id=0;
    for (const [i,record] of records.entries()) {
      const step = path[i-1], next = batch.nodes[step?.to??0];
      const row = find(previous?.state.tag,step?.reply);
      const {event} = record, input = trace[i].input.event;
      requireThat(same(record.before,previous?.state) && event?.kind===input?.kind &&
        event?.attemptId===input?.attemptId && event?.claimGen===input?.claimGen &&
        same(event?.payload,input?.payload),"Different handle or attempt before a close");
      id+=row.sends.length;
      inspect(record,row,next,id);
      previous=next;
    }
  }
  return {plain:build.bindings[name],machine:m,verify};
}

export async function batchHandles(compiler,file,control,batch,build) {
  let status = "open";
  try {
    build ??= await compile(compiler,file,new URL("./ownership-probe.mjs",import.meta.url).href,{observeReleases:true});
    status = "disagreement";
    requireThat(control.status==="proved" && build.digest && build.digest===control.digest &&
      build.digest===batch.digest,"Missing queue proof or changed build");
    const moves = build.observed.$batchMoves;
    need(moves,"Expected direct moves of two to four launch handles and unconditional field reads and closes");
    const find = table(control,moves);
    const graph = explore(control,find,moves.allocations);
    const probe = audit(build,batch,find);
    const result = {status:"proved",resource:moves.resource,sites:moves.sites,reply:moves.reply,digest:build.digest,...graph,
      ...handleAnswers(control,graph,moves.reply),transfers:moves.rows,checkedDecisions:1+batch.edges,bounds,
      scope:"All successful fresh decisions under the queue rules. slots[i] names the initial saved position of allocation i. Each history pairs a request field source with the source-level close executed on its reply.",
      limits:"Every ending has an answer for each required allocation. In every ending each matched handle closed on a reply to a request built from a field of that handle. This need not be the same field, value or attempt across retries. Without an ending both lists are empty. The private build observes closes erased by ordinary builds. Paths can be hypothetical. No guarantee of completion, remote identity or effects."};
    if (result.lost.length) result.execution = await replayHandleLoss(batch,result,probe);
    return result;
  } catch (e) {
    return {status:e instanceof Unsupported ? "unsupported" : status,reason:e.message.slice(0,200)};
  }
}

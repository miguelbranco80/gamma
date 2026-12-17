import { checkedActions } from "./caller-action-run.mjs";

function groups(claim,kind) {
  const key=r=>JSON.stringify([r.event,r.to,r.operation,claim.noPriorWrites.includes(r.state)]);
  return [...Map.groupBy(claim.rows.filter(r=>r.kind===kind),key).values()];
}
const when=g=>g[0].event+" in "+g.map(r=>r.state).join(" or ");
const show=d=>[d.view,...d.to].join(".")+" = "+JSON.stringify(d.value);

// Name every active state and both actions of a two-event protocol.
// "Either" refers to the two states with a common stop transition.
// The other states ignore both events. Nothing is inferred from names.
function twoEvents(c,stops,queues,label) {
  if (c.callers.length!==2 || stops.length!==1 || queues.length!==1 ||
      stops[0].length!==2 || queues[0].length!==1) return;
  const [[{event,state,operation}]]=queues, stop=stops[0][0].event;
  if (stop===event || !stops[0].some(r=>r.state===state)) return;
  const first=stops[0].find(r=>r.state!==state).state;
  const silent=c.live.filter(s=>s!==state && s!==first);
  const parts=[event+" · "+first+" ignores it, "+state+" queues "+operation+".",
    stop+" stops both before writes ("+label+").", ...silent.map(s=>s+" ignores both.")];
  return parts.join(" ");
}

// One caller can act in every live state, including while a read is
// pending. A separate caller's branching handler need not be summarized
// to say which states ignore this one. Account for every state here.
function readStops(c,samples) {
  if (!c.rows.some(r=>r.kind==="read") || c.noPriorWrites.length!==c.live.length+c.finals.length) return [];
  const lines=[];
  for (const event of c.callers) {
    const rows=c.rows.filter(r=>r.event===event);
    const stops=rows.filter(r=>r.kind==="stop");
    const idle=rows.filter(r=>r.kind==="ignore");
    if (!stops.length || stops.length+idle.length!==c.live.length ||
        stops.some(r=>r.to!==stops[0].to) ||
        rows.some(r=>!samples.some(s=>s.cell===c.rows.indexOf(r)))) continue;
    const where=xs=>xs.map(r=>r.state).join("/");
    const line=event+" · "+where(stops)+" → finish in "+stops[0].to+"."+
      (idle.length ? " Ignored in "+where(idle)+"." : "");
    if (line.length<=126) lines.push(line);
  }
  return lines;
}

// Keep the existing paired execution instead if even one cell is open
// or the line is long. Never clip an exception or silently drop a state.
function compact(c,samples) {
  const stops=groups(c,"stop"), queues=groups(c,"queue");
  if (!stops.length || !c.rows.some(r=>r.kind==="ignore") ||
      c.rows.some((r,i)=>r.kind==="handler" || !samples.some(s=>s.cell===i) ||
        r.kind!=="ignore" && (!c.noPriorWrites.includes(r.state) || !c.noFutureWrites.includes(r.to)))) return [];
  function label(to) {
    const fields=c.displays.filter(d=>d.state===to && typeof d.value==="string");
    return fields.length===1 ? JSON.stringify(fields[0].value) : "in "+to;
  }
  const parts=stops.map(g=>when(g)+" → stop before any write ("+label(g[0].to)+").");
  for (const g of queues) parts.push(when(g)+" queues "+g[0].operation+".");
  for (const g of groups(c,"ignore")) parts.push(when(g)+" ignored.");
  const line=twoEvents(c,stops,queues,label(stops[0][0].to)) ?? parts.join(" ");
  return line.length<=126 && line.replace(/\s+/g," ")===line ? [line] : [];
}

export function callerActionLines(report,digest,brief=false) {
  const c=checkedActions(report,digest);
  if (!c) return [];
  if (brief) return c.rows.some(r=>r.kind==="read") ? readStops(c,report.samples) : compact(c,report.samples);
  const lines=["Caller actions on fresh instances · Assumes the new input commits and the view can be read.",
    "  A write here means a queued command. Cancellation cannot recall an earlier delivery."];
  for (const g of groups(c,"stop")) {
    const {state,to}=g[0];
    const fields=c.displays.filter(d=>d.state===to).map(show);
    const note=c.noPriorWrites.includes(state) ? "No writes before, during or after this action." :
      "No new requests. Earlier writes are not ruled out.";
    lines.push("  "+when(g)+" → stop in "+to+". "+note,...fields.map(s=>"    "+s));
  }
  for (const g of groups(c,"queue")) {
    const {state,to,operation}=g[0];
    const once=c.noPriorWrites.includes(state) && c.noFutureWrites.includes(to);
    lines.push("  "+when(g)+" → "+to+". Queues one "+operation+"."+(once?" No other writes in this instance.":""));
  }
  for (const g of groups(c,"read")) {
    const {to,operation}=g[0];
    lines.push("  "+when(g)+" → "+to+". Queues one read of "+operation+".");
  }
  for (const state of c.live) {
    const rows=c.rows.filter(r=>r.state===state);
    const ignored=rows.filter(r=>r.kind==="ignore").map(r=>r.event);
    if (ignored.length) lines.push("  "+state+" ignores "+ignored.join(", ")+".");
    for (const r of rows.filter(r=>r.kind==="handler"))
      lines.push("  "+state+" handles "+r.event+". See line "+r.line+" for the outcome.");
  }
  const n=c.rows.filter(r=>r.kind!=="handler").length;
  lines.push("  Terminal states ignore further caller inputs. Ignoring an input can still consume its ID.",
    "  SQLite examples for "+report.samples.length+" of "+n+" stops, reads, writes or ignores. Some inputs may be unreachable.");
  return lines;
}

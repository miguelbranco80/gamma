import {same} from "./load.mjs";
import {change} from "./receipt-run.mjs";
import {readInfluenceReview} from "./reply-influence-review.mjs";

const read=(value,path)=>path.split(".").reduce((x,k)=>x[k],value);
const values=({x,r})=>[read(x.read.event.payload,r.field),x.changed].map(v=>JSON.stringify(v));
const quiet=(q,c)=>!q.guarded && q.result==="open" && c.pair==="open" && c.store==="open" && c.viewNow==="excluded" && c.viewLater==="excluded" &&
  Object.keys(c).filter(k=>/ (presence|metadata|body|now)$/.test(k)).every(k=>c[k]==="excluded");

function visible(views) {
  const d=change(...views);
  return d && d.path.join(".")+" "+JSON.stringify(d.before)+" → "+JSON.stringify(d.after);
}

function selection({x,r,q}) {
  if (x) {
    if (!same(...x.initial) || x.fixed) return 9;
    if (x.output) return 0;
    if (!x.writes[0]) return 1;
    return typeof x.changed==="number"?2:3;
  }
  return quiet(q,r.claims)?4:9;
}

// A concrete handoff pair is stronger than a lone mismatching value.
// Never abbreviate a witness by dropping the extra fixed mismatch.
export function briefInfluence(e,out) {
  for (const item of readInfluenceReview(e,out).sort((a,b)=>selection(a)-selection(b))) {
    if (selection(item)===9) break;
    const {r,x}=item;
    const lines=[];
    if (!x) {
      lines.push("Proved · On "+r.event+" at L"+r.line+", changing only "+r.field+" cannot change later queued writes or views.",
        "Both runs must take this exit and commit on the same later inputs and clocks.");
    } else {
      const [a,b]=values(item),step=x.next.event.kind;
      const start="SQLite · Changing only "+r.event+"."+r.field;
      if (x.output) {
        const detail="SQLite · Only "+r.event+"."+r.field+" changed. "+step+" sent "+x.operation+"."+x.output+" "+a+" → "+b+".";
        lines.push(detail.length<=126?detail:start+" changed "+x.operation+"."+x.output+" on "+step+".");
        if (x.shared) lines.push("Same simulated "+x.shared.input.event.kind+" reply · "+visible(x.shared.views)+".");
        else if (r.claims.viewLater==="excluded")
          lines.push("Proved · From this exit at L"+r.line+", views agree if both runs commit on the same later inputs and clocks.");
      } else {
        lines.push("SQLite · Only "+r.event+"."+r.field+" changed ("+a+" → "+b+"). "+step+
          " called "+x.operation+" only for "+(x.writes[0]?a:b)+".");
      }
      if (x.prior.length) lines.push("Both runs first accepted "+x.prior[0].event.kind+".");
    }
    if (lines.every(s=>s.length<=126 && !/[\r\n]/.test(s))) return {lines,r,x};
  }
}

function explain(item) {
  const {r,x}=item,c=r.claims;
  const label=r.event+" → "+r.to+" at L"+r.line;
  if (!x) return quiet(item.q,c)?["  Proved · "+label+" · Changing only "+r.field+" cannot change later queued writes or views."]:[];
  if (!same(...x.initial)) return [];
  const [a,b]=values(item),op=x.operation,step=x.next.event.kind;
  const prior=x.prior.length?" After "+x.prior[0].event.kind+".":"";
  const fixed=x.fixed?" Both replies already differed from the request on "+x.fixed+".":"";
  const lines=["  SQLite · "+label+" · "+r.field+" "+a+" → "+b+"."+prior+fixed];
  const seen=visible(x.views);
  if (x.output) {
    lines.push("    On "+step+", both runs called "+op+". Only "+x.output+" differed."+
      (seen?" "+seen+".":" The views still agreed."));
    if (x.shared) lines.push("    With the same simulated "+x.shared.input.event.kind+" reply · "+visible(x.shared.views)+".");
    if (c[op+" presence"]==="excluded")
      lines.push("    Proved · Whether a step queues "+op+" cannot change."+
        (c.viewLater==="excluded"?" No later public view can differ.":""));
  } else {
    lines.push("    "+step+" reached "+op+" only for "+(x.writes[0]?a:b)+"."+(seen?" "+seen+".":""));
    const prefix=op+" field sent.";
    const fields=Object.keys(c).filter(k=>k.startsWith(prefix) && k.endsWith("."+r.field) && c[k]==="excluded");
    if (fields.length && c[op+" both"]==="open")
      lines.push("    Proved · If both queue "+op+" on a matching step, "+fields.map(k=>k.slice(prefix.length)).join(", ")+" must agree.");
  }
  return lines;
}

export function influenceDetails(e,out) {
  if (!e.replyInfluence) return [];
  const rows=readInfluenceReview(e,out);
  if (!rows.length) return ["Later effects of read replies remain open. "+(e.replyInfluence.error??"Missing matching evidence.")];
  const lines=rows.flatMap(explain);
  if (!lines.length) return [];
  return ["After changing just one read reply field · Same first exit and public views.",
    "  Pairs start together and commit on the same later inputs and clocks. Each SQLite pair uses simulated services.",
    ...lines,"  Proofs cover queued writes and successful views. No assumption of delivery or service behavior."];
}

// Each short line stands on its own and includes every reply of the
// operation in that state. Never clip a label or a late exception.
import {same} from "./load.mjs";
import {labeledCases} from "./decision-formula-text.mjs";
import { checkedPublicTables,checkedTables } from "./reply-table-run.mjs";

function conditionText({left,op,right,literal}) {
  if (typeof literal==="boolean" && left.endsWith(".#isSome"))
    return left.slice(0,-8)+(op==="=="?" is present":" is absent");
  if (typeof literal==="boolean") return left+"="+(op==="==");
  const readable={"==":"=","!=":"≠","<=":"≤",">=":"≥"}[op] ?? op;
  return left+" "+readable+" "+(right ?? JSON.stringify(literal));
}

function band(c) {
  if (c.condition) return c.condition.all ?
    "if "+c.condition.all.map(conditionText).join(" and ")+" → " : "otherwise → ";
  if (!c.field) return "";
  const name=c.field==="input" ? "" : c.field.slice(6)+"=";
  const range=c.flag!==undefined ? String(c.flag) : c.lo===c.hi ? String(c.lo) : c.lo+"…"+c.hi;
  return name+range+" ";
}

export function answer(c) {
  if (!c.text) return JSON.stringify(c.value);
  const {prefix,suffix,source}=c.text;
  const from=source.startsWith("start.") ? source : "reply"+source.slice(5);
  return [prefix && JSON.stringify(prefix),from,suffix && JSON.stringify(suffix)]
    .filter(Boolean).join(" + ");
}

function summarize({state,operation,field,entries,callerCommit},brief) {
  const key=[field.view,...field.to].join(".");
  const groups=new Map();
  for (const {event,cells} of entries) {
    const cases=labeledCases(cells);
    const split=!brief && cases.some(([,when])=>when);
    const outcomes=cases.map(([c,when])=>(when ? when+" → " : band(c))+answer(c)+
      (brief ? "" : " ("+(c.possibleStates?.join(" or ")??c.state)+(c.terminal ? ", final" : "")+")")).join(split ? ".\n    " : ", ");
    if (!groups.has(outcomes)) groups.set(outcomes,[]);
    groups.get(outcomes).push(event.split("::")[1]);
  }
  const parts=[...groups].map(([text,tags])=>tags.join("/")+" "+text+".");
  if (!brief) return ["After "+operation+" in "+state+" read "+key+".",...parts.map(s=>"  "+s)];
  const line=(callerCommit?"At caller commit · ":"")+state+" · "+operation+" → "+key+" · "+parts.join(" ");
  if (line.length<=126 && line.replace(/\s+/g," ")===line) return [line];
  return [];
}

export function tableLines(report,digest,brief=false) {
  const claims=checkedTables(report,digest);
  const launch=c=>c.text?.source.startsWith("start.");
  const uses=(claim,test)=>claim.entries.some(e=>e.cells.some(test));
  if (brief) {
    // Keep space for direct reply values before launch or literal returns.
    const later=c=>Number(uses(c,v=>v.returned || launch(v)));
    return claims.sort((a,b)=>later(a)-later(b)).flatMap(c=>summarize(c,true)).slice(0,2);
  }
  const lines=claims.length ? ["Proved on committed replies and successful reads. Some inputs may be unreachable.",
    ...claims.flatMap(c=>summarize(c,false))] : [];
  const visible=checkedPublicTables(report,digest);
  if (visible.length) {
    lines.push("Fresh runs only · public answers after deferred replay on a matching commit and successful read.",
      "The listed states include all possible final destinations. Some can be unreachable.");
    for (const c of visible) {
      if (c.liveFlag) lines.push("  A matching "+c.operation+" reply in "+c.state+" requires "+
        c.liveFlag.slice(0,-8)+" to be present.");
      lines.push(...summarize(c,false));
    }
  }
  if (claims.some(c=>c.callerCommit))
    lines.push("These are caller snapshots at the remote reply commit. A later local reply can change the ticket.");
  if (claims.some(c=>uses(c,v=>v.text && !launch(v))))
    lines.push("Here reply means the payload. SQLite varied each copied reply field while keeping the preceding steps fixed.");
  if (claims.some(c=>uses(c,launch)))
    lines.push("Here start means the launch arguments. SQLite varied each copied argument with the same later inputs.");
  if (report?.digest===digest && digest) {
    if (report.truncated) lines.push("Other reply fields remain open at the review limit.");
    const open=report.rows.find(r=>r.reason && !visible.includes(r.public?.claim));
    if (open) lines.push("Public replies in "+open.state+" remain open for "+open.operation+". "+open.reason+".");
  }
  return lines;
}

// A table that cannot fit may still have a complete two-way answer
// for one named reply. Show every comparison and both public outcomes.
export function matchLines(report,digest) {
  const lines=[];
  for (const claim of checkedTables(report,digest)) {
    if (claim.callerCommit || summarize(claim,true).length) continue;
    const {state,field}=claim, key=[field.view,...field.to].join(".");
    for (const {event,cells} of claim.entries) {
      const [yes,no]=cells,tests=yes?.condition?.all;
      if (cells.length!==2 || !tests?.length || !same(no.condition?.otherwise,[tests]) ||
          !tests.every(t=>t.op==="==" && /^input\.\w+$/.test(t.left) && t.right==="saved"+t.left.slice(5))) continue;
      const names=tests.map(t=>t.left.slice(6)).join(", ");
      const line=state+" · "+event+" → "+key+" · if "+names+(tests.length===1?" matches":" match")+" saved → "+answer(yes)+". Else "+answer(no)+".";
      if (line.length<=126 && line.trim().replace(/\s+/g," ")===line) lines.push(line);
    }
  }
  return lines;
}

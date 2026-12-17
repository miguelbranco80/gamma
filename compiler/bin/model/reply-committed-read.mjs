// Use the checked formula for the payload *at commit*. Neither an
// intermediate state nor a decision that only proves a final tag
// establishes a displayed value. Check every retained SQLite history
// against that formula and the separately built public reader.
import {sameValue as same} from "../../../runtime/src/index.ts";
import {checkEarly as check} from "./early-input-run.mjs";
import {hash} from "./load.mjs";
import {answerText} from "./read-answers.mjs";
import {readAnswer} from "./read-formula.mjs";
import {checkPrefix} from "./remote-prefix-run.mjs";
import {checkClock} from "./remote-same-clock.mjs";
import {excludedAt} from "./remote-fifo-exclusions.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {replyBoundary} from "./reply-fifo.mjs";

export function readCommit(p,answers,state,histories,{fifo=false}={}) {
  const label=fifo?"committed FIFO result":"committed result";
  check(histories.length,"No committed read in "+state);
  return answers.map(({view,dispatch,arms})=>{
    const formula=arms.find(a=>a.state===state)?.evidence.formula;
    const read=p.views[view];
    check(formula && typeof read==="function" && hash(Function.prototype.toString.call(read))===dispatch,
      "Different view or destination for "+view);
    for (const t of histories) {
      check(t.state.tag===state && Object.hasOwn(t.views??{},view),"Missing "+label+" for "+view);
      let expected,actual;
      try {
        expected=readAnswer(formula,t.state);
        actual=read(structuredClone(t.state));
      } catch (e) {
        throw new RequestMismatch("Reading the "+label+" failed for "+view+" · "+e.message);
      }
      check(same(expected,t.views[view]) && same(expected,actual),"Different "+label+" for "+view);
    }
    return {view,state,formula,examples:histories.length};
  });
}

// A proved reply accounts for every feasible exit, including the
// complete saved record. The public reader is total on that record.
// Look for a route from each possible final state to the same view.
export function committedAnswers(plan,p,h,row,answers) {
  if (!answers.length || row.status!=="proved" || !h || p.machine.local || row.claim.peer ||
      row.commit?.fold || row.mode==="local" || !row.complete || !row.examples.length) return [];
  const {claim,commit,examples,buffered=[]}=row;
  const states=new Set(claim.cells.map(c=>c.to));
  const histories=[...examples,...buffered];
  check(h.from===row.state && h.event===row.event && h.line===row.line &&
    row.exits===h.routes.length && claim.cells.every(c=>!c.unknown.length && h.routes[c.index]?.to===c.to &&
      h.routes[c.index].entered===c.entered),"Different handler in committed read");
  let method="direct";
  if (claim.fifo?.decision) {
    // The tag-only induction permits callers that rewrite the payload.
    // Prefix induction also proves every saved field up to the first
    // entry, the selected record and the inert suffix.
    if (commit?.status!=="proved") return [];
    if (row.fifoExclusions?.clock) {
      checkClock(row);
      method="clock";
      for (const [i,g] of commit.graph.entries()) for (const r of g.routes)
        if (!excludedAt(row.fifoExclusions,i).includes(r.to)) states.add(r.to);
    } else if (commit.prefix) {
      checkPrefix(row);
      method="prefix";
      const to=commit.prefix.select?.to;
      if (to && !row.fifoExclusions?.destinations.includes(to)) states.add(to);
    } else return [];
    histories.push(...commit.extended);
    if (commit.replacement) histories.push(commit.replacement);
  } else {
    // Recheck the boundary from the independent dispatch inventory.
    // Ignored and re-deferred inputs cannot change the answer.
    try { replyBoundary(plan,p,row.state,[h]); }
    catch { return []; }
  }
  const byState=Map.groupBy(histories,t=>t.state.tag);
  check([...byState.keys()].every(tag=>states.has(tag)),"Unlisted state in committed read");
  if ([...states].some(tag=>!byState.has(tag))) return [];
  const routes=[...states].flatMap(state=>readCommit(p,answers,state,byState.get(state)));
  return answers.map(({view})=>({from:row.state,event:row.event,view,method,
    cases:routes.filter(x=>x.view===view).map(({state,formula,examples})=>({state,formula,examples}))}));
}

export function committedLines({view,cases}) {
  return cases.map(({state,formula})=>{
    const value=answerText(formula);
    return "At commit in "+state+" · "+view+(value.length<=2048?" = "+value:" · see evidence.readSafety");
  });
}

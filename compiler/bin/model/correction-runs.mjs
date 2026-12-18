import {bounds} from "./correction-history.mjs";
import {auditCorrection,read} from "./correction-observations.mjs";
import {comparisonSearch,correctionSearch} from "./correction-search.mjs";
import {checkEarly} from "./early-input-run.mjs";
import {eventTransaction} from "./event-transaction.mjs";
import {same} from "./load.mjs";
import {directReplyStep} from "./reply-prefixes.mjs";
import {inputsFor,substitute,valid} from "./source-inputs.mjs";

function step(p,previous,proposal,gaps) {
  const inputs=proposal.fixed?[proposal.fixed]:inputsFor(p,proposal,previous,gaps);
  for (const x of inputs) if (valid(p,x) && x.atMs===0) {
    const s=directReplyStep(p,previous,x,gaps);
    if (!s || s.observation.emits.length || s.frame.timers.length || s.frame.deferred.length ||
        proposal.to && s.frame.state.tag!==proposal.to) continue;
    return s;
  }
}

// The quote must survive each correction with its attempt and contents
// unchanged. Actual handoff before the first edit is checked in SQLite.
function build(p,suggestion,gaps,allowQuiet=false) {
  const steps=[];
  for (const [i,proposal] of suggestion.entries()) {
    const previous=steps.at(-1)?.frame;
    const s=step(p,previous,proposal,gaps),last=i===suggestion.length-1;
    if (allowQuiet && last && s && !s.frame.pending.length && !s.queued[0].length) return [...steps,s];
    if (!s || s.frame.pending.length!==1 || s.queued[0].length!==Number(!i || last)) return;
    const [q]=s.frame.pending;
    if (q.safeUntilMs!=null || !!q.readonly===last || i && !last && !same(q,previous.pending[0])) return;
    steps.push(s);
  }
  return steps;
}

async function run(p,path,claim,stats) {
  stats.stores++;
  const {commits,requests,calls}=await eventTransaction(p,path,0,{validation:true,claimBefore:1});
  checkEarly(same(commits.map(c=>c.input),path.map(s=>s.input)),"Different committed correction inputs");
  const trial={commits,requests,calls};
  return {...trial,observed:auditCorrection(claim,trial)};
}

function* confirmations(p,path,claim,gaps) {
  const {choice,rows}=claim;
  const start=read(path[0].input.init,choice.start);
  const latest=read(path.at(-2).input.event.payload,choice.input);
  const frame=path.at(-1).frame,ordered=read(frame.pending[0].payload,claim.sent);
  // The commanded amount can differ from the latest correction.
  // Probe both sides of that amount too. Equality and an inclusive
  // lower bound look identical if every receipt stops at the command.
  const values=new Set([latest,ordered,start,ordered-1,ordered+1,latest-1,latest+1]);
  const seen=new Set();
  for (const {event,fields,from} of rows.slice(1)) {
    if (seen.has(event) || !from.includes(frame.state.tag)) continue;
    seen.add(event);
    for (const field of fields) for (const n of values) if (Number.isSafeInteger(n)) {
      const reply=step(p,frame,{event,fields:{now:0,[field]:n}},gaps);
      if (!reply || reply.frame.pending.length || reply.queued[0].length ||
          read(reply.input.event.payload,field)!==n || !p.machine.terminalTags.has(reply.frame.state.tag)) continue;
      yield [...path,reply];
    }
  }
}

export async function correctionRuns(plan,p,claim,stats) {
  const gaps=new Set();
  for (const suggestion of correctionSearch(plan,claim,stats)) {
    const path=build(p,suggestion,gaps);
    if (!path || stats.stores>=bounds.stores) continue;
    const prefix=await run(p,path,claim,stats),trials=[prefix];
    for (const extended of confirmations(p,path,claim,gaps)) {
      if (trials.length>=7 || stats.stores>=bounds.stores) break;
      if (trials.some(t=>same(t.commits.at(-1).input,extended.at(-1).input))) continue;
      const answer=await run(p,extended,claim,stats);
      checkEarly(same(answer.commits.slice(0,-1),prefix.commits),"Confirmation changed the common prefix");
      trials.push(answer);
    }
    return trials;
  }
}

// Repeat the actual prefix at the boundary before trying new histories.
// Substitute only the selected reply field. A different legal reply
// might decline the order, in which case there is no quantity to show.
function* neighbors(first,field) {
  const copy=first.commits.map(({input})=>({fixed:input}));
  const {fixed:x}=copy.pop();
  const latest=first.observed.latest;
  for (const n of [latest-1,latest,latest+1]) if (Number.isSafeInteger(n)) {
    const payload=substitute(x.event.payload,{[field]:n},["input"]);
    if (!same(x.event.payload,payload))
      yield [...copy,{fixed:{...x,event:{...x.event,payload}}}];
  }
}

function covered({latest,sent,offered,quiet},field) {
  if (quiet) return ["quiet"];
  const b=offered[field];
  return [latest<b?"smaller":latest>b?"larger":"equal",
    ...sent!==latest?[sent>latest?"atMostLatest":"atLeastLatest"]:[],
    ...sent!==b?[sent>b?"atMostReply":"atLeastReply"]:[],
    ...sent!==latest && sent!==b?["oneOf"]:[]];
}

export async function comparisonRuns(plan,p,claim,first,stats) {
  const [row]=claim.rows;
  if (row.relations.length!==1) return [];
  const [{field,...answers}]=row.relations,trials=[],gaps=new Set();
  const missing=new Set([...Object.keys(answers).filter(k=>!answers[k]),"smaller","equal","larger"]);
  if (row.alternative) missing.add("quiet");
  function mark(t) {
    const before=missing.size;
    for (const goal of covered(t.observed,field)) missing.delete(goal);
    return missing.size<before;
  }
  mark(first);
  for (const search of [neighbors(first,field),comparisonSearch(plan,claim,stats,missing)]) {
    for (const suggestion of search) {
      if (!missing.size || stats.stores>=bounds.stores) return trials;
      const path=build(p,suggestion,gaps,true);
      if (!path || path.at(-1).frame.pending.some(x=>x.kind!==claim.operation)) continue;
      const t=await run(p,path,claim,stats);
      if (mark(t)) trials.push(t);
    }
  }
  return trials;
}

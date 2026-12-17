import {cases,branches,append,arrow} from "./decision-rows.mjs";
import {same} from "./load.mjs";
import {answer} from "./reply-table-text.mjs";
import {remoteBranches,replyGroups} from "./remote-rule-text.mjs";
import {checkedRemoteCoverage} from "./remote-rules.mjs";
import {checkedTables} from "./reply-table-run.mjs";
import {checkedAssignments} from "./reply-assignments.mjs";
import {foldAnswerLine} from "./reply-fold.mjs";
import {checkedCoverage} from "./reply-coverage.mjs";

const key=(state,event)=>JSON.stringify([state,event]);

// Only project away a displayed constant if the saved-state read below
// already shows the same literal. A field can instead hold live data.
function shown(answers,state,field,c) {
  let v=answers.find(x=>x.view===field.view)?.arms.find(a=>a.state===state)?.evidence.formula;
  for (const name of field.to) v=v?.record?.find(x=>x.name===name)?.value;
  return v && !c.text && Object.hasOwn(v,"literal") && same(v.literal,c.value);
}

function entries(answers,tables) {
  const cells=tables.map(({entry})=>entry.cells);
  const steps=rows=>rows.map(({state,terminal,condition,field,lo,hi,flag})=>({state,terminal,condition,field,lo,hi,flag}));
  // Two views may split the same reply at different points. Display
  // each table intact, never zip up two different partitions.
  if (cells.length>1 && !cells.every(a=>same(steps(a),steps(cells[0]))))
    return tables.flatMap(t=>entries(answers,[t]));
  const lines=[];
  for (const [c,when] of cases(cells[0])) {
    const dest=c.possibleStates?.join(" or ")??c.state;
    const text=(c.terminal?"finish in ":"next ")+dest;
    const group=arrow("",when,text);
    for (const {field,entry,caller} of tables) {
      const cell=entry.cells[cells[0].indexOf(c)];
      if (shown(answers,dest,field,cell) && !caller) continue;
      append(group,(caller?"at caller commit ":"")+[field.view,...field.to].join(".")+" = "+answer(cell));
    }
    lines.push(...group);
  }
  return lines;
}

export function replyRows(e,digest,answers,callers=[]) {
  const byEvent=new Map(),byState=new Map(),destinations=new Map(),written=new Set();
  const add=(state,...lines)=>byState.set(state,[...byState.get(state)??[],...lines]);
  for (const t of checkedTables(e.replyTables,digest)) for (const entry of t.entries) {
    const k=key(t.state,entry.event);
    if (!byEvent.has(k)) byEvent.set(k,[]);
    byEvent.get(k).push({entry,field:t.field,caller:t.callerCommit});
  }
  const covered=checkedCoverage(e.replyCoverage,digest,e);
  const remote=checkedRemoteCoverage(e.remoteRules,digest);
  const proved=remote?.rows.filter(x=>x.status==="proved")??[];
  const beforeReplay=new Set();
  for (const {row,events,label} of replyGroups(proved)) {
    const {state,fifo}=row.claim;
    add(state,...remoteBranches("  "+label,row,{compact:true,callers}));
    for (const event of events) {
      const k=key(state,event);
      if (row.commit?.fold && covered?.folds && covered.folds.remote===remote.evidence &&
          covered.folds.reads===e.readSafety?.evidence && answers.length) {
        for (const a of covered.folds.values)
          if (a.from===state && a.event===event) add(state,"        "+foldAnswerLine(a));
      }
      if (fifo?.decision) beforeReplay.add(k);
      written.add(k);
    }
  }
  for (const {claim:c} of checkedAssignments(e.replyAssignments,digest)) {
    const k=key(c.state,c.event);
    if (written.has(k) || c.cells.some(x=>x.unknown.length)) continue;
    add(c.state,...branches("  "+c.event,c));
    written.add(k);
  }
  for (const [k,tables] of byEvent) {
    const [state,event]=JSON.parse(k);
    // A reply's proved effects and the formulas on each destination
    // already determine the visible answer when both have been shown.
    const computed=tables.every(({field,entry,caller})=>!caller && entry.cells.every(c=>
      !c.possibleStates && answers.some(v=>v.view===field.view && v.arms.some(x=>x.state===c.state))));
    if (written.has(k) && !beforeReplay.has(k) && computed) continue;
    const lines=entries(answers,tables);
    if (!destinations.has(state)) destinations.set(state,new Map());
    const groups=destinations.get(state),signature=JSON.stringify(lines);
    if (!groups.has(signature)) groups.set(signature,[]);
    groups.get(signature).push(event);
  }
  for (const [state,groups] of destinations) for (const [signature,events] of groups) {
    const [line,...rest]=JSON.parse(signature);
    const op=events[0].split("::")[0];
    const label=events.every(x=>x.startsWith(op+"::")) ?
      op+"::"+events.map(x=>x.split("::")[1]).join("/") : events.join(" / ");
    add(state,"  Outcome only · "+label+line,...rest.map(x=>"    "+x));
  }
  const gaps=new Set(covered?.answers.filter(x=>!written.has(key(x.state,x.event)) &&
    !byEvent.has(key(x.state,x.event))).map(x=>x.state+" + "+x.event));
  for (const x of remote?.rows??[]) {
    const k=key(x.state,x.event);
    if (!written.has(k) && !byEvent.has(k)) gaps.add(x.state+" + "+x.event);
  }
  return {byState,visible:destinations.size>0,gaps:[...gaps],covered:!!covered,remote};
}

// Which number goes out after a caller may have changed it? Check each
// comparison in both directions on committed handlers. A terminal name
// carries no policy meaning. Never choose one because it sounds positive.
import {bounds,history,numbers,track} from "./correction-history.mjs";
import {inductRelations,relationCertificate} from "./induction.mjs";
import {and,invariant,or} from "./induction-logic.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {query,wrong} from "./reply-result.mjs";
import {solve} from "./source-prefix.mjs";

const {latest,count,value}=history;
const operators=["=","<",">","<=",">=","distinct"];
const rel=(op,a,b)=>"("+op+" "+a+" "+b+")";
const negate=x=>"(not "+x+")";
const minmax=(op,x,y)=>"(ite "+rel(op,x,y)+" "+x+" "+y+")";
const prefix=({terminal,event})=>event+(terminal?" → "+terminal:" at queue");

function targets(plan,p,{reply,operation,offered}) {
  const ends=new Set(plan.states.filter(s=>s.terminal).map(s=>s.tag));
  const groups=[{event:reply,fields:offered}];
  for (const event of new Set(plan.handlers.map(h=>h.event))) {
    if (!event?.startsWith(operation+"::")) continue;
    const fields=numbers(plan,p,event);
    if (!fields.length) continue;
    const tags=plan.handlers.filter(h=>h.event===event).flatMap(h=>h.routes.map(r=>r.to));
    for (const terminal of new Set(tags)) if (ends.has(terminal)) groups.push({event,fields,terminal});
  }
  requireThat(groups.length<=bounds.sites,"Large correction reply inventory");
  return groups;
}

function candidates({terminal,fields}) {
  const rhs=terminal?["sent","latest","start"]:["latest","start"];
  const tests=fields.flatMap(field=>rhs.flatMap(source=>operators.map(op=>({field,op,source}))));
  const sources=terminal?[]:[{source:"latest"},{source:"start"},...fields.map(field=>({source:"reply",field})),
    ...fields.flatMap(field=>["min","max"].map(source=>({source,field})))];
  return {tests,sources};
}

function expression({pre},choice,{source,field}) {
  if (source==="sent") return pre[value];
  if (source==="start") return pre[choice.start];
  if (source==="latest") return pre[latest];
  if (source==="reply") return pre[field];
  return minmax(source==="min"?"<=":">=",pre[latest],pre[field]);
}

// These questions are independent. An amount can fit both limits and
// still lose a unit, or equal one of two operands and exceed the other.
const comparisons={
  atMostLatest:(n,a,b)=>rel("<=",n,a),
  atMostReply:(n,a,b)=>rel("<=",n,b),
  oneOf:(n,a,b)=>or([rel("=",n,a),rel("=",n,b)]),
  atLeastLatest:(n,a,b)=>rel(">=",n,a),
  atLeastReply:(n,a,b)=>rel(">=",n,b)
};

function explain(m,goal,choice,index) {
  const {terminal,event}=goal;
  const parts=m.steps.filter(s=>s.h.event===event);
  const from=[...new Set(parts.map(s=>s.h.from))];
  requireThat(from.length && !from.includes(null),"Missing decision for correction");
  let header="; "+prefix(goal)+"\n";
  const steps=parts.map(s=>{
    const active="revision"+index+"Step"+s.id;
    header+="(define-fun "+active+" () Bool "+and([s.guard,invariant(m.states.get(s.h.from),s.pre)])+")\n";
    const yes=terminal?String(s.r.to===terminal):s.send?.when??"false";
    return {...s,active,yes};
  });
  const some=(side,test=()=>"true")=>or(steps.flatMap(s=>{
    if (side===true && s.yes==="false" || side===false && s.yes==="true") return [];
    return [and([s.active,side===null?"true":side?s.yes:negate(s.yes),test(s)])];
  }));
  const compare=(s,t)=>rel(t.op,s.pre[t.field],expression(s,choice,t));
  const {tests,sources}=candidates(goal);
  let script=header+"; attainable in projection, alternative, any wrong count\n"+
    query(some(true))+query(some(false))+query(some(null,s=>wrong(s.pre[count],terminal?1:0)));
  for (const source of sources)
    script+="; Different from "+JSON.stringify(source)+"?\n"+
      query(some(true,s=>wrong(s.send.fields[m.sent],expression(s,choice,source))));
  if (!terminal) for (const field of goal.fields) for (const [name,test] of Object.entries(comparisons))
    script+="; Can the queued number break "+name+" with "+field+"?\n"+
      query(some(true,s=>negate(test(s.send.fields[m.sent],s.pre[latest],s.pre[field]))));
  for (const test of tests)
    script+="; Fails on target or alternative? "+JSON.stringify(test)+"\n"+
      query(some(true,s=>negate(compare(s,test))))+query(some(false,s=>negate(compare(s,test))));
  return {script,goal:{...goal,from},sufficient:conditions=>
    query(some(false,s=>and(conditions.map(t=>compare(s,t)))))};
}

// Only the final conjunction needs to be sufficient. An excluded
// alternative with the condition is stronger than seeing one good case.
function shorter(conditions) {
  return conditions.filter((t,i)=>conditions.findIndex(x=>x.field===t.field)===i);
}

function interpret(goals,answers,final) {
  requireThat(same(answers.slice(0,2),["sat","unsat"]) && answers.every(x=>x==="sat" || x==="unsat") &&
    answers.length<=bounds.checks,"Missing correction induction");
  let i=2;
  function excluded() {
    requireThat(i<answers.length,"Truncated correction proof");
    return answers[i++]==="unsat";
  }
  const rows=goals.map(goal=>{
    const {tests,sources}=candidates(goal);
    const possible=!excluded(),alternative=!excluded(),unique=excluded();
    const equal=sources.filter(excluded);
    const relations=goal.terminal?[]:goal.fields.map(field=>({
      field,...Object.fromEntries(Object.keys(comparisons).map(name=>[name,excluded()]))
    }));
    const necessary=tests.filter(()=>{
      const required=excluded(),always=excluded();
      return required && !always;
    });
    // Keep the strongest comparison for each pair.
    const conditions=necessary.filter((x,i)=>!necessary.slice(0,i).some(t=>t.field===x.field && t.source===x.source));
    return {...goal,possible,alternative,unique,sources:possible?equal:[],conditions:possible?conditions:[],
      relations:possible?relations:[]};
  });
  if (final) for (const row of rows) {
    row.exact=excluded() && row.possible;
    const less=shorter(row.conditions);
    if (less.length<row.conditions.length && excluded()) {
      requireThat(row.exact,"Stronger and weaker correction proofs disagree");
      row.sufficient=less;
    }
  }
  requireThat(i===answers.length,"Extra correction checks");
  return rows;
}

export function proveCorrection(plan,p,topic,choice) {
  const m=track(plan,topic,choice);
  m.sent=topic.sent;
  const {proof,stats}=inductRelations(m);
  const certificate=relationCertificate(m);
  requireThat(certificate.startsWith(m.header) && hash(certificate)===proof.digest,"Changed correction induction");
  const questions=targets(plan,p,topic).map((goal,i)=>explain(m,goal,choice,i));
  let script=m.header+"(push 1)\n"+certificate.slice(m.header.length)+"(pop 1)\n"+
    questions.map(q=>q.script).join("");
  const goals=questions.map(q=>q.goal);
  const preliminary=solve(script,bounds).split("\n"),suggested=interpret(goals,preliminary,false);
  for (const [i,q] of questions.entries()) {
    const {conditions}=suggested[i],less=shorter(conditions);
    script+="; Can "+prefix(q.goal)+" be absent with all these conditions?\n"+q.sufficient(conditions);
    if (less.length<conditions.length)
      script+="; Can we use one comparison per reply field?\n"+q.sufficient(less);
  }
  const expected=solve(script,bounds).split("\n");
  requireThat(same(expected.slice(0,preliminary.length),preliminary),"Unstable correction answers");
  const rows=interpret(goals,expected,true);
  const {operation,sent,lines}=topic;
  return {claim:{operation,sent,lines,choice,rows},stats,script,
    proof:{solver:proof.solver,expected,digest:hash(script)}};
}

export function checkCorrection({claim:{rows},proof}) {
  const goals=rows.map(({event,fields,terminal,from})=>({event,fields,from,...terminal && {terminal}}));
  return same(rows,interpret(goals,proof.expected,true));
}

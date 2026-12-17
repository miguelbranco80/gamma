// Propose a short history, omit each of the two updates in turn, and
// compare the actual choices. No direct installation of saved records in
// SQLite. A model for the end of the history is never a reachability proof.
import { sameValue as same } from "../../../runtime/src/index.ts";
import { better,choiceProduct,marker,relation } from "./choice-proof.mjs";
import { commitStep,decision } from "./guided-replay.mjs";
import { and } from "./induction-logic.mjs";
import { hash, requireThat, wireKey } from "./load.mjs";
import { checkCommands,RequestMismatch } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { model } from "./solver-values.mjs";
import { inputsFor,valid } from "./source-inputs.mjs";
import { query,rename,solve } from "./source-prefix.mjs";

const at = (record,key)=>key.path.split(".").reduce((v,k)=>v[wireKey(k)],record);

function* paths(plan,{h,row}) {
  const starts = plan.handlers.filter(g=>g.from===null).flatMap(g=>
    g.routes.filter(r=>r.to===row.state).map(r=>({h:g,r})));
  const updates = row.slots.map((name,side)=>plan.handlers.filter(g=>g.from===row.state && g!==h)
    .flatMap(g=>g.routes.filter(r=>r.to===row.state && r.updates[marker(name)]==="true")
      .map(r=>({h:g,r,side}))));
  for (const init of starts) for (const a of updates[0]) for (const b of updates[1]) {
    for (const pair of [[a,b],[b,a]]) yield [init,...pair,{h,goal:"true"}];
  }
}

function goals(row) {
  if (row.requiresBoth) return [{index:null}];
  const tests = row.order.flatMap((_,index)=>[0,1].map(side=>({index,side})));
  if (row.tie!==null) tests.push({index:row.order.length,side:row.slots.indexOf(row.tie)});
  return tests;
}

// Prefer small inputs and examples in which two priorities disagree.
// If necessary accept a less constrained witness for this branch.
function targets(keys,{index,side},now) {
  if (index===null) return ["together"];
  const terms = ["eligible","different"];
  const values = [];
  for (const [i,k] of keys.entries()) {
    const favoured = i===index ? side : 1-side;
    if (i<index) terms.push(relation(k,"="));
    else if (i===index) terms.push(better(k,favoured));
    const smaller = k.order==="ascending" ? favoured : 1-favoured;
    for (const [j,v] of [k.left,k.right].entries()) {
      const n = i<index || j===smaller ? 1 : 2;
      values.push("(= "+v+" "+(k.type==="Instant" ? "(+ "+now+" "+n+")" : n)+")");
    }
  }
  const plain = and(terms);
  if (keys[index+1]) terms.push(better(keys[index+1],1-side));
  return [and([...terms,...values]),and(terms),plain];
}

function assignments(plan,q,path,tests,bounds) {
  const last = path.length-1;
  requireThat((last+3)*plan.smt.length<=bounds.bytes,"Choice example header too large");
  const prefix = query(path,plan,bounds);
  const {head,fields} = choiceProduct(plan,q,last);
  const keys = q.row.order?.map(k=>({...fields.find(f=>f.path===k.path),...k})) ?? [];
  const now = rename(q.h.vars.now,last);
  const base = path.slice(0,last).map((_,i)=>rename(plan.smt,i)).join("")+
    head+"(assert "+prefix.test+")\n";
  const options = tests.map(t=>{
    const prefs = targets(keys,t,now);
    return [...prefs.map(x=>and([x,prefix.immediate,prefix.small])),...prefs];
  });
  const ask = (x,values="")=>"(push 1)\n(assert "+x+")\n(check-sat)\n"+values+"(pop 1)\n";
  const answers = solve(base+options.flat().map(x=>ask(x)).join(""),bounds).split("\n");
  requireThat(answers.length===options.flat().length && answers.every(x=>["sat","unsat","unknown"].includes(x)),
    "Incomplete choice example search");
  const selected = options.flatMap((xs,i)=>{
    const index = answers.splice(0,xs.length).indexOf("sat");
    return index<0 ? [] : [{test:tests[i],term:xs[index]}];
  });
  if (!selected.length) return [];
  const get = "(get-value ("+prefix.variables.map(v=>v.id).join(" ")+"))\n";
  const script = base+selected.map(s=>ask(s.term,get)).join("");
  const models = solve(script,bounds).split(/^sat\n/m);
  requireThat(!models.shift() && models.length===selected.length,"Incomplete choice assignments");
  const digest = hash(script);
  return selected.map(({test},i)=>{
    const values = model(prefix,models[i].trim());
    const steps = path.map(({h,r,side},j)=>({event:h.event,from:h.from,to:r?.to,side,
      fields:Object.fromEntries(Object.entries(values).filter(([k])=>k.startsWith(j+":"))
        .map(([k,v])=>[k.slice(k.indexOf(":")+1),v]))}));
    return {test,steps,digest};
  });
}

async function replay(p,fresh,row,steps,omit,gaps,stats) {
  stats.replays++;
  return scriptedRun(fresh,async run=>{
    let frame;
    const trace = [], issued = [];
    for (const step of steps) {
      if (step.side===omit) continue;
      requireThat((frame?.state.tag??null)===step.from,"Unexpected choice state");
      const input = inputsFor(p,step,frame,gaps).find(x=>valid(p,x));
      requireThat(input,"Missing choice input");
      const before = frame && run.state();
      const next = decision(p,frame,input);
      frame = next.frame;
      requireThat(frame && (!step.to || step.to===frame.state.tag) && next.steps.length===1 &&
        !next.steps[0].deferred && !next.steps[0].ignored,"Unexpected choice path");
      const delivered = await commitStep(run,{input,...next});
      const rows = checkCommands(run,issued,next);
      trace.push({atMs:input.atMs,...delivered});
      if (!same(frame.state,run.state()) || !same(frame.context,run.store.getContext("sample")))
        throw new RequestMismatch("Choice replay and saved data differ");
      if (step!==steps.at(-1)) continue;
      const ids = new Set(next.queued.flat().map(c=>c.attemptId));
      const requests = rows.filter(r=>ids.has(r.attemptId) && r.kind===row.operation);
      const after = run.state();
      return {trace,before,after,context:frame.context,requests,calls:run.calls};
    }
  });
}

function outputs(row,run) {
  if (row.operation) return run.requests.map(r=>r.payload[row.field]);
  return run.after.tag===row.to ? [run.after.value] : [];
}

// Evaluate the proposed rule independently on the saved JSON. First
// verify all three histories really hold context, input, clock and every
// other saved value fixed. A spurious prefix supplies no evidence.
function compare(row,runs,test) {
  const [joint,...single] = runs;
  const slots = row.slots.map(wireKey);
  const candidates = slots.map(k=>joint.before.value[k]);
  if (!candidates.every(v=>v?.tag==="Some")) return;
  const pair = candidates.map(v=>v.value);
  if (same(...pair)) return;
  for (const [i,run] of single.entries()) {
    const expected = {...joint.before.value,[slots[1-i]]:{tag:"None"}};
    if (!same(run.context,joint.context) || !same(run.trace.at(-1),joint.trace.at(-1)) ||
        run.before.tag!==joint.before.tag || !same(run.before.value,expected)) return;
    const taken = outputs(row,run);
    if (row.requiresBoth && taken.length) throw new RequestMismatch("A single record was sufficient");
    if (!row.requiresBoth && !same(taken,[pair[i]])) return;
  }
  const result = outputs(row,joint);
  const winner = pair.findIndex(value=>same(result,[value]));
  if (row.requiresBoth) return winner<0 ? undefined : {kind:"both",pair,selected:row.slots[winner],runs};
  const prefer = key=>{
    const [x,y] = pair.map(record=>at(record,key));
    return x===y ? null : Number((x<y)!==(key.order==="ascending"));
  };
  const ranking = row.order.map(prefer);
  const index = ranking.findIndex(x=>x!==null);
  const side = index<0 ? row.slots.indexOf(row.tie) : ranking[index];
  if (winner!==side || winner<0) throw new RequestMismatch("The saved selection contradicts the choice proof");
  if (row.guards) {
    const command = ({kind,readonly,payload,timeoutMs,safeUntilMs})=>({kind,readonly,payload,timeoutMs,safeUntilMs});
    if (!same(command(joint.requests[0]),command(single[winner].requests[0])))
      throw new RequestMismatch("The guarded request differs from the successful solo request");
  }
  if ((index<0 ? row.order.length : index)!==test.index || side!==test.side) return;
  const kind = index<0 ? "tie" : ranking[index+1]===1-side ? "tradeoff" : "priority";
  return {kind,pair,selected:row.slots[side],field:row.order[index]?.path,runs};
}

export async function examples(plan,p,fresh,q,bounds,stats,gaps) {
  const {row} = q;
  const remaining = new Set(goals(row));
  for (const path of paths(plan,q)) {
    if (stats.paths>=bounds.paths) { gaps.add("choice paths"); break; }
    stats.paths++;
    for (const {test,steps,digest} of assignments(plan,q,path,[...remaining],bounds)) {
      if (stats.replays+3>bounds.replays) { gaps.add("choice replays"); return; }
      const runs = [];
      try {
        for (const omit of [null,1,0]) runs.push(await replay(p,fresh,row,steps,omit,gaps,stats));
      } catch (e) {
        if (e instanceof RequestMismatch) throw e;
        gaps.add(e.message.slice(0,145));
        continue;
      }
      const example = compare(row,runs,test);
      if (!example) continue;
      row.examples.push({...example,queryDigest:digest});
      remaining.delete(test);
    }
    if (!remaining.size) { row.status="proved"; return; }
  }
  gaps.add("Missing SQLite triples for "+row.event);
  if (row.guards) row.reason = "Could not confirm every case in SQLite with executable guards";
}

// Recheck each joint run against its two solo runs before adding a rule
// to a handler. The order of discovery can differ from the order of goals.
export function checkChoiceExamples(row) {
  const remaining=new Set(goals(row));
  const answers=[...Array(remaining.size).fill("sat"),"unsat"];
  if (row.tie===null) answers.push("unsat");
  requireThat(remaining.size && row.examples.length===remaining.size &&
    same(answers,row.proof.expected) && row.proof.questions.length===answers.length &&
    /^[0-9a-f]{64}$/.test(row.proof.digest),"Incomplete choice proof");
  for (const x of row.examples) {
    const {runs}=x;
    requireThat(/^[0-9a-f]{64}$/.test(x.queryDigest) && runs.length===3 &&
      runs.every(r=>r.before.tag===row.state && r.trace.at(-1).event.kind===row.event &&
        r.requests.every(c=>c.kind===row.operation)),"Incomplete choice triple");
    const test=[...remaining].find(goal=>{
      const seen=compare(row,runs,goal);
      return seen && x.kind===seen.kind && x.field===seen.field && x.selected===seen.selected &&
        same(x.pair,seen.pair);
    });
    requireThat(test && remaining.delete(test),"Missing or repeated ranking example");
  }
}

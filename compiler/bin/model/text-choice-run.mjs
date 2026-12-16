// Use a source path only to propose an initial input. Require actual
// committed pairs differing in one input leaf per claimed operand.
import { sameValue as same } from "../../../runtime/src/index.ts";
import { enforcedProgram } from "./compare-rules.mjs";
import { commitStep,decision } from "./guided-replay.mjs";
import { and } from "./induction-logic.mjs";
import { observed } from "./invariant-samples.mjs";
import { requireThat } from "./load.mjs";
import { checkCommands,RequestMismatch } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { inputsFor,substitute,valid } from "./source-inputs.mjs";
import { proposals } from "./source-prefix.mjs";
import { program } from "./upgrade-store.mjs";

function verify(ok,message) {
  if (!ok) throw new RequestMismatch(message);
}

function edit(input,changes) {
  const payload = substitute(input.event.payload,changes,["input"]);
  return {...input,event:{...input.event,payload}};
}

async function replay(p,fresh,row,steps,changes,gaps) {
  const actual = [];
  const machine = {...fresh.machine,
    init(init,alloc,atMs,...rest) {
      actual.push(structuredClone({init,atMs}));
      return fresh.machine.init(init,alloc,atMs,...rest);
    },
    step(state,event,alloc,atMs,...rest) {
      const input = structuredClone({event,atMs});
      if (event.payload===undefined) delete input.event.payload;
      actual.push(input);
      return fresh.machine.step(state,event,alloc,atMs,...rest);
    },
  };
  return scriptedRun({machine},async run=>{
    const trace = [], issued = [];
    let frame;
    for (const step of steps) {
      const last = step===steps.at(-1);
      requireThat((frame?.state.tag??null)===step.from,"Unexpected state on text path");
      let input = inputsFor(p,step,frame,gaps).find(x=>valid(p,x));
      requireThat(input,"Missing input for text example");
      if (last) input = edit(input,changes);
      requireThat(valid(p,input),"Changed input failed validation");
      const before = frame?.state, next = decision(p,frame,input);
      frame = next.frame;
      requireThat(frame && (last || frame.state.tag===step.to) && next.steps.length===1 &&
        !next.steps[0].ignored && !next.steps[0].deferred && !frame.deferred.length,"Unexpected text path");
      const delivered = await commitStep(run,{input,...next});
      trace.push({atMs:input.atMs,...delivered});
      const rows = checkCommands(run,issued,next);
      verify(same(run.state(),frame.state) && same(run.store.getContext("sample"),frame.context),
        "Different state or context in SQLite");
      if (!last) continue;
      verify(same(trace,actual) && trace.at(-1).event.kind===row.event,"Different inputs at generated decision");
      const calls = next.queued.flat();
      const request = rows.find(r=>r.attemptId===calls[0]?.attemptId);
      verify(calls.length===1 && request?.kind===row.operation && request.status==="Pending",
        "Unexpected request in SQLite");
      const inputAt = key=>observed({input:actual.at(-1).event.payload},key);
      const value = observed({sent:request.payload},row.field);
      verify((!row.flag || typeof inputAt(row.flag)==="boolean") && row.keys.every(k=>Number.isSafeInteger(inputAt(k))),
        "Missing controlling input");
      const active = row.flag && inputAt(row.flag) || row.keys.length && row.keys.every(k=>inputAt(k)<=row.limit);
      verify(value===(active ? row.yes : row.no),"Queued text differs from the proved formula");
      return {trace,before,request,value,calls:run.calls};
    }
  });
}

async function controls(row,run) {
  const histories = [await run({})], examples = [];
  async function compare(key,index,changes) {
    const left = histories[index], right = await run(changes);
    const at = k=>observed({input:left.trace.at(-1).event.payload},k);
    const before = at(key);
    const after = changes[key], expected = left.trace.slice();
    expected[expected.length-1] = edit(expected.at(-1),{[key]:after});
    requireThat(same(expected,right.trace) && same(left.before,right.before) &&
      before===(key===row.flag ? false : row.limit) && left.value!==right.value,"No independent change for "+key);
    const fixed = Object.fromEntries([row.flag,...row.keys].filter(k=>k && k!==key).map(k=>[k,at(k)]));
    examples.push({key,before,after,fixed,from:left.value,to:right.value,pair:[index,histories.length]});
    histories.push(right);
  }
  // Start exactly at the common limit. Hold all other operands fixed
  // and move just one across the boundary. Test the flag outside it.
  for (const key of row.keys) await compare(key,0,{[key]:row.limit+1});
  if (row.flag) {
    const changes = {[row.flag]:true};
    if (row.keys.length) changes[row.keys[0]]=row.limit+1;
    await compare(row.flag,row.keys.length ? 1 : 0,changes);
  }
  Object.assign(row,{histories,examples,status:"proved"});
}

export async function replayChoices(compiler,file,plan,checks,result,gaps) {
  const p = await enforcedProgram(compiler,file);
  requireThat(p.info.digest===plan.digest && !p.machine.local,"Expected the same standalone program");
  const fresh = await program(compiler,file,p);
  const targets = checks.flatMap(({h,row})=>{
    const terms = row.keys.map(k=>"(= "+h.vars[k]+" "+row.limit+")");
    if (row.flag) terms.push("(not "+h.vars[row.flag]+")");
    const plain = {h,target:row,goal:and(terms)};
    // Prefer distinct starting strings that do not equal either output.
    // If the prefix cannot use them, try without this preference.
    const names = Object.keys(h.shape).filter(k=>k.startsWith("start.") && h.shape[k]==="String");
    const fresh = names.map((k,i)=>"(= "+h.vars[k]+" "+(plan.strings.length+i)+")");
    return fresh.length ? [{h,target:row,goal:and([...terms,...fresh])},plain] : [plain];
  });
  const todo = new Set(checks.map(q=>q.row));
  for (const {steps,target:row} of proposals(plan,targets,result,gaps,result.bounds)) {
    if (!todo.has(row)) continue;
    if (result.explored.stores+1+row.keys.length+Number(!!row.flag)>result.bounds.stores) {
      gaps.add("text replays");
      break;
    }
    try {
      await controls(row,changes=>{
        result.explored.stores++;
        return replay(p,fresh,row,steps,changes,gaps);
      });
      todo.delete(row);
      if (!todo.size) return;
    } catch (e) {
      if (e instanceof RequestMismatch) throw e;
      gaps.add(e.message.slice(0,150));
    }
  }
  for (const row of todo) row.reason = "Missing independent SQLite examples";
}

// One sampled launch. Use the checked build to read one decision per saved
// state and reply tag. The slot-by-slot explorer supplies the states and
// expected labelled edges. TLC decides which attempt answers and survives.
import assert from "node:assert/strict";
import { sameValue } from "../../runtime/src/index.ts";
import { compile, same } from "../../compiler/bin/model/load.mjs";
import { writeBatches } from "../../compiler/bin/model/write-batches.mjs";

const table = () => {
  const rows = [];
  const index = x => {
    const i = rows.findIndex(y=>same(x,y));
    return i<0 ? rows.push(x) : i+1;
  };
  return {rows,index};
};
const tuple = xs => "<<"+xs.join(",")+">>";
const set = xs => "{"+xs.join(",")+"}";

export async function project(compiler, file) {
  const {bindings,observed,digest} = await compile(compiler,file,undefined,{observeReleases:true});
  const batch = await writeBatches(compiler,file,digest);
  // Require the whole-handler exclusions, unit replies, bounded launch
  // and complete state exploration. Do not export a partial table.
  assert.equal(batch.status,"explored",batch.reason);
  const names = Object.keys(bindings).filter(k=>k.endsWith("Machine") && bindings[k]?.protocol);
  assert.equal(names.length,1);
  const [name] = names;
  const machine = bindings[name], probe = observed[name];
  const {nodes,tags,operation,init,bodies} = batch;
  const states = table(), commands = table(), closes = table();
  const images = nodes.map(n=>[states.index(n.state), n.pending.map(commands.index), n.answered.map(i=>i+1)]);
  const enabled = new Set(images.filter(([,q])=>q.length).map(([s])=>s));
  const done = states.rows.flatMap((s,i)=>machine.terminalTags.has(s.tag)?[i+1]:[]);
  function decision(state,tag) {
    // The whole-handler exclusions allow different IDs and clock readings
    // from the queue explorer. Check the instrumented build separately.
    const event = {kind:operation+"::"+tag,attemptId:17,claimGen:1};
    function run(m) {
      let id=100;
      const context=m.extractContext(init), allocate=()=>id++;
      const step = state ? m.step(state,event,allocate,7,context) : m.init(init,allocate,7,context);
      m.protocol.decision(m.version,step,context);
      assert.equal(id,100+step.outboxCmds.length);
      assert.ok(!step.deferred && !step.cancelledAttempts.length && !step.timers.length &&
        !step.emits.length && !step.transfers?.length);
      return step;
    }
    const d = run(machine);
    observed.$releases.length=0;
    assert.deepEqual(run(probe),d);
    const closed = observed.$releases.map(({event:e,state:s,line,ordinal,handle})=>{
      assert.deepEqual(e,event);
      assert.equal(s,state.tag);
      return {state:s,line,ordinal,handle};
    });
    const sent = d.outboxCmds.map(({attemptId,...cmd},i)=>{
      assert.equal(attemptId,100+i);
      assert.equal(cmd.kind,operation);
      return commands.index(cmd);
    });
    return [states.index(d.nextState),Number(d.entered),sent,closes.index(closed)];
  }
  const [first,entered,start] = decision();
  assert.equal(entered,1);
  assert.deepEqual([first,start,[]],images[0]);
  const rules = states.rows.flatMap((state,i)=>!enabled.has(i+1) ? [] :
    tags.map((tag,j)=>[i+1,j+1,...decision(state,tag)]));
  assert.equal(states.rows.length,Math.max(...images.map(x=>x[0])));
  const credit = commands.rows.map(c=>1+bodies.findIndex(b=>sameValue(c.payload,b)));
  const ordinary = tags.flatMap((tag,i)=>["TimedOut","UncertainCrash"].includes(tag)?[]:[i+1]);
  const decisions = ["---------------- MODULE Decisions ----------------",
    "Initial == "+tuple([first,tuple(start),"{}"]), "Done == "+set(done), "Credit == "+tuple(credit),
    "Ordinary == "+set(ordinary),
    "Rules == "+set(rules.map(([s,t,d,e,q,c])=>tuple([s,t,d,e,tuple(q),c]))),"=================================================="].join("\n")+"\n";
  return {decisions,images,batch,rules,dictionary:{states:states.rows,commands:commands.rows,closes:closes.rows}};
}

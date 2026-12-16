// Independent boundary witnesses. Exhaust the two declared numeric inputs
// and fade setting for a single clean licensed offer at a fixed clock.
// Repeated offers and adapter behavior are outside this finite experiment.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { compile } from "../../compiler/bin/model/load.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source = resolve(import.meta.dirname,"../auto-holdout/radio/app.gamma");
const { bindings:{ radioMachine:m } } = await compile(gamma,source);
const next = () => 1;
const take = { kind:"Take" };
m.protocol.event(take);
let runs = 0, issued = 0, lower = 0, upper = 0;
for (let window = 15; window <= 300; window++) {
  const args = { station:"A",slot:"B",window,daytime:true,airTime:1000 };
  m.protocol.arguments(args);
  const ctx = m.extractContext(args);
  m.protocol.context(ctx);
  const checked = step => { m.protocol.decision(m.version,step,ctx); return step; };
  const fresh = checked(m.init(args,next,0,ctx)).nextState;
  const reached = new Set();
  for (let seconds = 1; seconds <= 900; seconds++) for (const canFade of [false,true]) {
    const offer = { kind:"Offer",payload:{ cut:{ track:"C",seconds,licence:"A",clean:true,canFade } } };
    m.protocol.event(offer);
    const selected = checked(m.step(fresh,offer,next,0,ctx));
    assert.equal(selected.outboxCmds.length,0);
    const commands = checked(m.step(selected.nextState,take,next,0,ctx)).outboxCmds;
    const admitted = seconds >= window - 8 && seconds <= (canFade ? window + 2 : window - 5);
    runs++;
    assert.equal(commands.length,admitted ? 1 : 0);
    if (!admitted) continue;
    assert.equal(commands[0].kind,"Playout.queue");
    const actual = commands[0].payload.cue.seconds;
    assert.equal(actual,Math.min(window-5,seconds));
    reached.add(window-actual);
    issued++;
    if (actual === window-8) lower++;
    if (actual === window-5) upper++;
  }
  assert.deepEqual(reached,new Set([5,6,7,8]));
}
console.log({ runs,issued,lower,upper });

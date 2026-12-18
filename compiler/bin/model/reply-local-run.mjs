// Concrete paired examples, never a theorem or an inference from an
// unsuccessful search. Keep the two original tickets and only the
// affected ticket for each alternate schedule.
import {batchPlan,bounds} from "./batch-plan.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {requireThat,same} from "./load.mjs";
import {ordinary} from "./recurrence-store.mjs";
import {load,Unsupported} from "./recovery.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {edits,limits,localPlans} from "./reply-local-plans.mjs";
import {replayLocalDeliveries} from "./reply-local-store.mjs";
import {exchanged} from "./reply-tickets.mjs";

const identity=e=>[e.instance,e.slot,e.operation,e.attemptId,e.batch,e.writer.digest,e.version];
const external=e=>e.history.filter(t=>t.instanceId===e.batch && t.replyTo).map(t=>t.answer);
const sibling=e=>[identity(e),e.subject,e.prior,e.context,e.inputs,e.state,e.views];

function control(kind,slot,original,pair,swap) {
  const a=original[slot], b=pair[slot];
  check(same(identity(a),identity(b)) && same(sibling(original[1-slot]),sibling(pair[1-slot])),
    "A local control changed the ticket, binding or sibling");
  const payload=edits(a.input.event.payload,b.input.event.payload);
  const subject=edits(a.subject,b.subject);
  const prefix=edits(a.inputs.slice(0,-1),b.inputs.slice(0,-1));
  const writer=edits(external(a),external(b));
  const views=edits(a.views,b.views);
  if (kind==="subject") {
    check(subject.length===1 && prefix.length===1,"Expected one edited caller field and one changed queued field");
  } else if (kind==="other-ticket") {
    check(!subject.length && !prefix.length && same(a.prior,b.prior) && same(a.context,b.context) &&
      exchanged(a,b,original[1],swap),"Different waiting ticket or Writer answer");
  } else if (kind==="hidden") {
    check(!subject.length && !prefix.length && same(a.prior,b.prior) && same(a.context,b.context) &&
      same(a.writer.claim,b.writer.claim) && payload.length===1 && writer.length===1 && !views.length &&
      !same(a.state,b.state),"Expected one changed receipt, a different stored result and identical views");
  } else {
    check(!subject.length && !prefix.length && same(a.prior,b.prior) && same(a.context,b.context) && views.length,
      "Expected the same wait and a different public read");
    check(kind==="reply"?payload.length===1 && writer.length===1:payload.length>=2,
      "Different local receipt control");
  }
  return {...b,change:{kind,against:slot,subject,prefix,writer,payload,views,...swap && {swap}}};
}

export async function localDeliveries(compiler,file,digest,peer) {
  const explored={trials:0,stores:0,deliveries:0,controls:0}, gaps=new Set();
  const report={status:"sampled",digest,explored,bounds:{...bounds,...limits},examples:[],
    scope:"Two concurrent caller tickets in one real FIFO batch per fresh SQLite run. Each example is the owning caller at its local answer commit. Stores count completed paired runs, excluding proposal search.",
    limits:"Generated guards and simulated remote replies. A test verifier accepts the Writer read response for the current queued subject. No claim of recipient truth, eventual delivery, other schedules or evidence acceptance in production."};
  try {
    const pair=await load(compiler,file,false,peer);
    requireThat(digest && pair.local?.task.compiled===digest && pair.writer,
      "Missing linked Writer or changed caller digest");
    for (const gap of pair.gaps) gaps.add(gap);
    const source=await ordinary(compiler,pair);
    const {compiled,program,version}=pair.local.writer;
    report.writer={digest:compiled,program,version};
    let seed;
    try {seed=await batchPlan(source);}
    catch(e) {
      if (e instanceof Unsupported || e.code) throw e;
      throw new RequestMismatch("Paired queue preparation disagreed · "+e.message);
    }
    explored.search=seed.stats;
    const {base,plans}=localPlans(source,seed,explored,gaps);
    const fresh=await ordinary(compiler,pair);
    for (const [a,b] of [[source,fresh],[source.writer,fresh.writer]]) {
      check(a.info.digest===b.info.digest && same(a.machine.source,b.machine.source) &&
        same(a.machine.local,b.machine.local) && same(a.machine.terminalTags,b.machine.terminalTags),
        "Different compiled local participants");
    }
    async function run(plan) {
      const samples=await replayLocalDeliveries(fresh,plan);
      for (const sample of samples) {
        const expected=Object.fromEntries(Object.entries(source.views).map(([k,read])=>[k,read(sample.state)]));
        check(same(sample.views,expected) && sample.writer.digest===compiled,
          "Local public views or Writer changed on replay");
      }
      explored.stores++;
      explored.deliveries+=samples.length;
      return samples;
    }
    const original=await run(base);
    report.examples.push(...original);
    for (const {kind,slot,plan,swap} of plans) {
      if (explored.stores>=limits.stores) {gaps.add("paired replay budget");break;}
      report.examples.push(control(kind,slot,original,await run(plan),swap));
      explored.controls++;
    }
  } catch(e) {
    report.status=e instanceof RequestMismatch?"disagreement":"unverified";
    report.error=e.message.slice(0,220);
    report.examples=[];
  }
  return {...report,gaps:[...gaps]};
}

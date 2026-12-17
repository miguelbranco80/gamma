// Evaluate each prefix from the original reply and latest replacement,
// even when an intervening handler's stored result looks plausible.
import {sameValue as same} from "../../../runtime/src/index.ts";
import {checkEarly as check} from "./early-input-run.mjs";
import {valueAt} from "./event-values.mjs";
import {observed} from "./invariant-samples.mjs";
import {matchesCondition} from "./reply-conditions.mjs";

// Take two distinct real replacements, put a matching caller after the
// second and repeat the first in the inert suffix. A first-wins error
// and an early use of the suffix now disagree with the expected value.
export function replacementTrial(row,{update,select}) {
  if (!update?.values.length || !select) return;
  const trial=row.buffered.find(t=>t.batch.before[0].kind===update.event && t.batch.order[2]?.entered);
  if (!trial) return;
  const [last,trigger]=trial.inputs.slice(-3,-1);
  const differs=x=>update.values.some(({value:v})=>v.key?.startsWith("input") &&
    !same(observed({input:x.payload},v.key),observed({input:last.event.payload},v.key)));
  const other=row.buffered.flatMap(t=>t.batch.before).find(e=>e.kind===update.event && differs(e));
  if (!other) return;
  const callers=[other,last.event,trigger.event,other].map((event,i)=>
    ({event:{...event,eventId:"early-"+i},atMs:i<2?last.atMs:trigger.atMs}));
  return {example:trial.example,callers};
}

function equal(field,value,actual) {
  check(value!==undefined && value===observed(actual,field),"Different FIFO value for "+field);
}

export function checkPrefix({claim,examples,buffered,commit,fifoExclusions}) {
  const {base,update,select,sent}=commit.prefix, [c]=claim.cells;
  const passive=commit.graph[0].passive??[];
  let observedEntry=false;
  for (const t of [...buffered,...commit.extended,...commit.replacement?[commit.replacement]:[]]) {
    const {batch:{order,before},outbox}=t, e=examples[t.example];
    const initial={saved:e.prior.value,start:e.context,input:e.inputs.at(-1).event.payload};
    const current=new Map(base.map(v=>[v.field,valueAt(v.value,initial)]));
    function compare(state) {
      check(state.tag===c.to,"Different receiving state in FIFO replay");
      for (const [field,value] of current) equal(field,value,{saved:state.value});
    }
    compare(order[0].next);
    if (sent) {
      const q=outbox.find(x=>x.attemptId===e.schedule.nextAttemptId);
      check(q && q.kind===c.queue.operation && q.status==="Pending" && same(order[0].queued,[q.attemptId]),
        "Different pending request at FIFO commit");
      for (const v of sent) equal(v.field,valueAt(v.value,initial),{sent:q.payload,timeout:q.timeoutMs});
    }
    let entered=false;
    for (const [i,item] of before.entries()) {
      const d=order[i+1];
      if (entered) {
        check(same(d.next,order[i].next) && !d.queued.length,"Changed order after first entry");
        continue;
      }
      const vars={start:e.context,input:item.payload,saved:order[i].next.value};
      if (item.kind===update?.event) {
        for (const v of update.values) current.set(v.field,valueAt(v.value,vars));
      } else if (passive.some(x=>x.caller===item.kind)) {
        check(!select && !d.queued.length && same(order[i].next,d.next),"Passive input changed FIFO payload");
      } else {
        check(item.kind===select?.event,"Missing FIFO selector");
        entered=!select.tests.length || matchesCondition({all:select.tests},vars);
      }
      check(entered===d.entered,"Different first matching FIFO input");
      if (!entered) { compare(d.next); continue; }
      observedEntry=true;
      const q=outbox.find(x=>x.attemptId===e.schedule.nextAttemptId);
      check(q && d.next.tag===select.to && same(d.queued,[q.attemptId]) && q.kind===select.queue.operation &&
        q.status==="Pending","Different FIFO request or destination");
      for (const v of select.values) {
        const expected=v.value.key?.split(".")[0]==="saved"?current.get(v.value.key):valueAt(v.value,vars);
        equal(v.field,expected,{saved:t.state.value,sent:q.payload,timeout:q.timeoutMs});
      }
    }
    if (!entered) compare(t.state);
  }
  if (select) check(observedEntry!==!!fifoExclusions?.destinations.includes(select.to),
    "Missing or contradicted first FIFO entry");
}

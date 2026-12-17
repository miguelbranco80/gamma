// Optional larger audit. node --test 04-bench/automatic/choice-matrix.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkedRules,eventRules } from "../../compiler/bin/model/event-replay.mjs";
import { fixture,gamma,prove,radioProgram,rerunProof } from "./choice-cases.mjs";

const fields = ["peak_db","lag","noise"];
const wire = ["peakDb","lag","noise"];
const slots = ["short_wave","fm"];

function* permutations(xs) {
  if (!xs.length) yield [];
  for (const x of xs) for (const tail of permutations(xs.filter(y=>x!==y))) yield [x,...tail];
}

function source(order,descending,tie) {
  const test = order.reduceRight((next,i)=>{
    const key = fields[i], op = descending(i) ? ">" : "<";
    return "(a."+key+" "+op+" b."+key+" || (a."+key+" == b."+key+" && "+next+"))";
  },String(tie===0));
  return radioProgram(test,"noise: Nat, ");
}

// An independent numeric sort on the actual stored records. Require one
// deciding example per side and field, and a tie between distinct records.
function check(row,order,descending,tie) {
  assert.deepEqual(row.order.map(k=>k.path),order.map(i=>fields[i]));
  assert.deepEqual(row.order.map(k=>k.order),order.map(i=>descending(i) ? "descending" : "ascending"));
  assert.equal(row.tie,slots[tie]);
  const cases = new Set(["tie",...fields.flatMap(f=>slots.map(s=>f+" "+s))]);
  for (const {runs:[joint,left,right],selected} of row.examples) {
    const a = joint.before.value.shortWave.value, b = joint.before.value.fm.value;
    assert.notDeepEqual(a,b);
    assert.deepEqual(left.after.value,a);
    assert.deepEqual(right.after.value,b);
    let side=tie, label="tie";
    for (const i of order) {
      const diff = (a[wire[i]]-b[wire[i]])*(descending(i) ? -1 : 1);
      if (diff===0) continue;
      side = Number(diff>0);
      label = fields[i]+" "+slots[side];
      break;
    }
    assert.equal(selected,slots[side]);
    assert.deepEqual(joint.after,{tag:"Played",value:side ? b : a});
    assert(cases.delete(label),label);
  }
  assert.equal(cases.size,0);
}

test("all 96 priority lists, including every direction and both tie winners",async t=>{
  let total=0,histories=0;
  for (const order of permutations([0,1,2])) for (const tie of [0,1]) for (let mask=0;mask<8;mask++) {
    const descending = i=>Boolean((1<<i)&mask);
    const {dir,file,run} = fixture(t,source(order,descending,tie));
    try {
      const result = await run();
      const row = prove(result,dir,[...Array(7).fill("sat"),"unsat"]);
      check(row,order,descending,tie);
      // The general handler search makes its own histories. Check the
      // two joint decisions independently of the ranking examples.
      const events=await eventRules(gamma,file,result.digest,dir);
      const [mix]=checkedRules(events,result.digest);
      assert.equal(mix.complete,true);
      rerunProof(mix,dir,[...Array(5).fill("sat"),"unsat"]);
      assert.deepEqual(mix.examples.map(x=>x.index).sort(),[0,1,2,3,4]);
      for (const x of mix.examples.filter(r=>r.index>=3)) {
        const a=x.prior.value.shortWave.value, b=x.prior.value.fm.value;
        assert.notDeepEqual(a,b);
        let side=tie;
        for (const i of order) if (a[wire[i]]!==b[wire[i]]) {
          side=Number((a[wire[i]]>b[wire[i]])!==descending(i));
          break;
        }
        assert.equal(x.index,3+side);
        assert.deepEqual(x.state,{tag:"Played",value:side ? b : a});
      }
      total++;
      histories+=result.explored.replays;
    } catch (e) {
      t.diagnostic(JSON.stringify({order,mask,tie}));
      throw e;
    }
  }
  assert.equal(total,96);
  assert.equal(histories,2016);
});

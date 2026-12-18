// Run separately from CI. Compare public proofs against ordinary
// generated clients and real SQLite. No input comes from the solver.
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createRunner,SqliteGammaStore} from "../../../runtime/src/index.ts";
import {enforcedProgram} from "../../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan} from "../../../compiler/bin/model/induction.mjs";
import {compile} from "../../../compiler/bin/model/load.mjs";
import {checkedViewFields,proveReceiptViews} from "../../../compiler/bin/model/receipt-view-proof.mjs";
import {gamma,rerunProof} from "../choice-cases.mjs";

const q={from:"Sending",direct:"Gate.release::Done",loss:"Gate.release::TimedOut",
  checking:"Looking",recovered:"Gate.check::Seen"};
const paths=["v1.public_note","v1.public_count","v1.public_flag","v1.at"];
const record=`Snapshot { note: r.first_note, alt: r.second_note, count: r.value_n, other: r.value_m,
  lit: r.left, set: r.right, instant: s.instant }`;
const panel="Panel { public_note: z.note, public_count: z.count, public_flag: z.lit, at: z.instant }";
const text=expr=>panel.replace("z.note",expr);
const number=expr=>panel.replace("z.count",expr);
const exchange="s with { note: s.alt, alt: s.note, count: s.other, other: s.count, lit: !s.lit, set: s.lit }";
const joined=text("z.note + z.alt");
const cases={
  plain:{},
  changed:{read:record.replace("r.first_note","r.second_note").replace("r.value_n","r.value_m").replace("r.left","!r.right")},
  distinct:{read:record.replace("r.left","!r.left")},
  swapped:{a:joined,b:text("z.alt + z.note")},
  congruent:{a:joined},
  nested:{a:text('(z.note + z.alt) + "_"'),b:text('z.note + (z.alt + "_")')},
  folded:{a:text('z.note + "_"'),b:text('z.note + ("_" + "")')},
  prefixed:{a:text('"_" + z.note'),b:text('z.note + "_"')},
  redundant:{a:joined,b:text("if z.lit { z.note + z.alt } else { z.note + z.alt }")},
  suffix:{a:joined,b:text("z.note + z.note")},
  choose:{a:text("if z.lit { z.note } else { z.alt }"),b:text("if !z.lit { z.alt } else { z.note }")},
  eager:{write:record.replace("r.value_n","r.value_n + 1"),read:record,b:number("z.count + 1")},
  rounded:{a:number("z.count / 3"),b:number("-((-z.count) / 3)")},
  signs:{a:number("z.count / 3"),b:number("(-z.count) / 3")},
  shadow:{direct:"let s = r.first_note enter Direct(seed with { note: s })",
    recovered:"enter Recovered(seed with { note: r.first_note })"},
  retained:{write:"s",pass:exchange},
  param:{write:"seed",read:"s",pass:exchange},
  helper:{fn:"fn pick(first: String, other: String, second: Bool) -> String { if second { other } else { first } }",
    a:text("pick(z.note,z.alt,z.lit)"),b:text("pick(z.alt,z.note,!z.lit)")},
  unclocked:{write:"s"},
  clocks:{write:record.replace("s.instant","now")},
  lossclock:{pass:"s with {instant: now}"},
  crossed:{direct:"if now < s.instant { enter Direct(s) } else { enter Direct(seed) }",
    recovered:"if now >= s.instant { enter Recovered(seed) } else { enter Recovered(s) }",pass:exchange},
  gated:{direct:"if r.left { enter Direct(s) } else { enter Direct(seed) }",
    recovered:"if r.left { enter Recovered(s) } else { enter Recovered(seed) }",pass:exchange},
  constant:{a:text('"naïve 🇨🇭/x"'),b:text('"naïve 🇨🇭/y"')}
};

// A second version initializes the saved record from a separate input.
// This can expose an accidental substitution of immutable arguments.
function source(separate,{write=record,read=write,pass="s",fn="",a=panel,b=a,
  direct="enter Direct("+write+")",recovered="enter Recovered("+read+")"}) {
  return `module Locks
version 1
type Notice { left: Bool, right: Bool, first_note: String, second_note: String, value_n: Int, value_m: Int }
type Snapshot { note: String, alt: String, count: Int, other: Int, lit: Bool, set: Bool, instant: Instant }
type Panel { public_note: String, public_count: Int, public_flag: Bool, at: Instant }
${fn}
external Gate {
  send release(code: String, timeout: Duration) -> Done(Notice) | TimedOut | UncertainCrash
  send readonly check(code: String, timeout: Duration) -> Seen(Notice) | TimedOut
}
states v1 { Sending(Snapshot) Looking(Snapshot) terminal Direct(Snapshot) terminal Recovered(Snapshot) terminal Failed }
machine Locks(code: String, seed: Snapshot) uses Gate {
  init(${separate?"live: Snapshot":""}) => {
    send Gate.release(code, timeout: 1s) enter Sending(${separate?"live":"seed"})
  }
  state Sending(s) {
    on Gate.release::Done(r) => { ${direct} }
    on Gate.release::{TimedOut | UncertainCrash} => { send Gate.check(code, timeout: 1s) enter Looking(${pass}) }
  }
  state Looking(s) {
    on Gate.check::Seen(r) => { ${recovered} }
    on Gate.check::TimedOut => enter Failed
  }
}
view v1 -> Panel {
  Sending(s) => Panel { public_note: "Wait", public_count: 0, public_flag: false, at: s.instant }
  Looking(s) => Panel { public_note: "Check", public_count: 0, public_flag: false, at: s.instant }
  Failed => Panel { public_note: "Fail", public_count: 0, public_flag: false, at: 0 }
  Direct(z) => ${a}
  Recovered(z) => ${b}
}
`;
}

const words=["","A","B","_","naïve 🇨🇭","x\n\"\t","z\u0000k","人","组合","e\u0301","\u00e9","x","x","B","A",""];
const nums=[0,1,-1,-8,7,-11,-13,100,0,-9,12,15,-15,-115,99999,8];
const inputs=words.map((w,i)=>{
  const alt=words[(i+3)%words.length],count=nums[i],other=nums[(i+5)%nums.length],start=i%3===0?-2000:33;
  const lit=!!(i%2),set=!!(i&2);
  return {start,code:w,seed:{note:alt,alt:w,count:other,other:count,lit,set,instant:start+(i%4)*999},
    notice:{firstNote:w,secondNote:i%3?alt:w,valueN:count,valueM:other,left:lit,right:set},
    delay:i,direct:i*6,recovered:50-i};
});

async function display(b,input,separate,loss) {
  const {start,seed,code,notice}=input;
  const live={...seed,note:seed.alt,count:seed.other,lit:!seed.lit,instant:start+2};
  let now=start;
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"first",nowMs:()=>now});
  const calls=[];
  try {
    const runner=createRunner(b.locksMachine,store,{execEmit:assert.fail,async execSend(c) {
      calls.push(c.kind);
      assert.deepEqual(c.payload,{code});
      if (c.kind==="Gate.release") {
        if (loss) {now+=1000+input.delay;return {tag:"TimedOut"};}
        now+=input.direct;
        return {tag:"Done",value:notice};
      }
      assert.equal(c.kind,"Gate.check");
      now+=input.recovered;
      return {tag:"Seen",value:notice};
    }});
    runner.create("one",separate?{code,seed,live}:{code,seed});
    assert.deepEqual(runner.getState("one").state,{tag:"Sending",value:separate?live:seed});
    await runner.pumpUntilQuiescent("one",4);
    assert.deepEqual(calls,loss?["Gate.release","Gate.check"]:["Gate.release"]);
    const state=runner.getState("one").state;
    assert.equal(state.tag,loss?"Recovered":"Direct");
    const v=b.locksViews.v1(state);
    assert.deepEqual(Object.keys(v).sort(),["at","publicCount","publicFlag","publicNote"]);
    return [v.publicNote,v.publicCount,v.publicFlag,v.at];
  } finally {store.close();}
}

// Compare every claim, including directions for values other than the
// one changed in a given run. An open answer makes no prediction.
function check(r,pairs) {
  const holds=(relation,equal)=>assert.ok(relation==="open" ||
    relation===(equal?"equal":"different"),"Contradicted "+relation);
  assert.deepEqual(r.outcomes.map(x=>x.path),paths);
  for (const {direct,lookup} of pairs) {
    const matches=direct.map((x,i)=>x===lookup[i]);
    holds(r.all,matches.every(Boolean));
    r.outcomes.forEach((field,i)=>holds(field.relation,matches[i]));
    for (const a of r.implications) {
      const i=paths.indexOf(a.path);
      assert.ok(i>=0);
      if (a.directToLookup && direct[i]===a.value) assert.equal(lookup[i],a.value);
      if (a.lookupToDirect && lookup[i]===a.value) assert.equal(direct[i],a.value);
    }
  }
}

const totals={programs:0,equal:0,different:0,open:0,histories:0,answers:0,directions:0};
for (const separate of [false,true]) for (const [name,edit] of Object.entries(cases)) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-display-audit-"));
  try {
    const file=join(dir,"test.gamma");
    writeFileSync(file,source(separate,edit));
    const {bindings:b}=await compile(gamma,file);
    const pairs=[];
    for (const input of inputs) pairs.push({
      direct:await display(b,input,separate,false),lookup:await display(b,input,separate,true)
    });
    const p=await enforcedProgram(gamma,file);
    const plan=inductionPlan(gamma,file,p.info.digest,{views:true});
    const fields=checkedViewFields(plan,p);
    assert.deepEqual(fields.map(x=>x.path),paths);
    const r=proveReceiptViews(p,plan,q,fields,pairs,dir);
    rerunProof(r,dir,r.proof.expected);
    check(r,pairs);
    if (["nested","folded"].includes(name)) assert.equal(r.all,"equal");
    if (["swapped","prefixed"].includes(name)) assert.equal(r.all,"open");
    totals.programs++;
    totals[r.all]++;
    totals.histories+=2*pairs.length;
    totals.answers+=r.proof.expected.length;
    totals.directions+=r.implications.reduce((n,a)=>n+Number(a.directToLookup)+Number(a.lookupToDirect),0);
    console.log(separate?"separate":"seed",name,r.all,r.outcomes.map(x=>x.relation).join(" "));
  } catch (e) {
    console.error(separate?"separate":"seed",name);
    throw e;
  } finally {rmSync(dir,{recursive:true,force:true});}
}
assert.equal(totals.programs,48);
assert.equal(totals.histories,1536);
assert.ok(totals.equal>=22 && totals.different>=6 && totals.directions>=1640);
console.log(JSON.stringify(totals));

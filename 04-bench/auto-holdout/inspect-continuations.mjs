// Independent expectations for the pinned historical programs. No worker imports.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
const [file,root]=process.argv.slice(2);
const manifest=JSON.parse(readFileSync(join(root,"manifest.json")));
const output=readFileSync(file,"utf8").trim().split("\n").map(JSON.parse);
const cases=output.flatMap(x=>x.continuation?[x.continuation]:[]);
assert.equal(cases.length,140);
const labels={},ending={},paths={};
function check(c) {
  const {id,event,field,values,detail:d,accept:a}=c;
  const [m]=manifest.filter(x=>x.id===id);
  assert.equal(m.app,c.app);
  assert.deepEqual(c.refuse,{...a,terminal:false});
  assert.deepEqual(c.cancel,{handoff:"none",before:false,terminal:false,merged:true});
  let expected;
  if(m.app==="dispatch") {
    const [lane]=event.match(/pier|hill/);
    const press=lane==="pier"?"Pier":"Hill";
    const pressLabel=press+" / "+press+"-ticket";
    const wrong=id.startsWith("44aa1d5e") && lane==="hill";
    const requireBoth=id.startsWith("b1e7688e");
    const badQuantity=id.startsWith("19f44bcc") && field==="run.copies";
    const order=id.startsWith("f3722c37")?press+"-ticket":"job";
    const rejected="Unavailable";
    const final=(order==="job"?"Reserved ":"Check ")+pressLabel;
    const missing=wrong||requireBoth;
    const print=x=>({order,quote:{press,run:{artwork:"art",copies:x},ticket:press+"-ticket",cents:100,ready:60000,expires:90000}});
    const from={press,"run.artwork":"art","run.copies":100}[field];
    assert.deepEqual(values,[from,from===100?101:from+"?"]);
    assert.equal(d.initial,"Open");
    assert.deepEqual(d.commands,[missing?null:print(100),badQuantity?print(101):null]);
    assert.deepEqual(d.terminal,[missing?rejected:final,badQuantity?final:rejected]);
    assert.deepEqual(d.views,[[missing?rejected:"Booking "+press],[badQuantity?"Booking "+press:rejected]]);
    assert.equal(c.observedAt,badQuantity?"quote.run.copies":undefined);
    expected=missing?"none":badQuantity?"payload":"baseOnly";
  } else if (m.app==="field") {
    assert.equal(id.startsWith("a7aca2e1"),true);
    assert.equal(field,"station");
    assert.equal(c.observedAt,"slot.station");
    assert.deepEqual(values,["desk","desk?"]);
    assert.deepEqual(d.commands,values.map(station=>({slot:{parcel:"item",station,bay:"32",lease:"pass"}})));
    assert.deepEqual(d.terminal.map(x=>x.label),["Opened","Opened"]);
    assert.deepEqual(c.fixedTerminal.map(x=>x.label),["Opened","Ask staff"]);
    expected="payload";
  } else {
    assert.equal(id,"7a103c2d4356");
    assert.equal(field,"depot");
    assert.deepEqual(values,["Rigi","Rigi?"]);
    assert.deepEqual(d.commands,Array(2).fill({load:{transfer:"job",origin:"Rigi",destination:"Aare",units:42,stockRevision:"2",spaceRevision:"S"}}));
    assert.deepEqual(d.terminal,Array(2).fill({phase:"moved",units:42,detail:"receipt"}));
    expected="same";
  }
  assert.deepEqual(a,{handoff:expected,before:expected==="baseOnly",terminal:expected==="baseOnly",merged:["none","same"].includes(expected)});
  return m;
}
const increment=(obj,key)=>obj[key]=(obj[key]??0)+1;
for (const c of cases) {
  const m=check(c);
  increment(labels,c.accept.handoff+" "+m.group);
  if(c.observedAt)increment(paths,c.observedAt);
  if(c.accept.handoff==="baseOnly")increment(ending,c.detail.terminal[0].split(" ")[0]);
  for(const alter of [
    x=>x.detail.commands[0]={other:true},
    x=>x.detail.terminal[0]={label:"Other"},
    x=>x.accept.terminal=!x.accept.terminal,
    x=>x.values[0]=null,
  ]){
    const wrong=structuredClone(c);
    alter(wrong);
    assert.throws(()=>check(wrong),assert.AssertionError);
  }
}
console.log({labels,ending,paths,challenged:cases.length*4});

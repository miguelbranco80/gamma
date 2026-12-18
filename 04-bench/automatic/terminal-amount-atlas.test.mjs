// Independent traces. The real Atlas adapter persists and then reads the
// row in a second database. No solver, review examples or inferred rules.
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {compile} from "../../compiler/bin/model/load.mjs";
import {openAtlas} from "../field-trial/atlas.mjs";
import {fixture,gamma} from "./choice-cases.mjs";
import {source,display,recovered} from "./terminal-amount-cases.mjs";

const delivery=["direct","timeoutAfter","interruptAfter"];

async function play(b,dir,birds,write,wrong=false) {
  const work=mkdtempSync(join(dir,"case-"));
  const entry={survey:"lake",species:"tern",lead:"Agnes",partner:"Jules",birds};
  const expected={entry,accession:"AT-804"};
  const plan=wrong ? {write,directSlip:expected,lookupSlip:expected} : {write};
  const atlas=openAtlas(join(work,"atlas.db"),plan);
  const issued=[],receipts=[];
  const Atlas={
    async submit(args,context) {
      issued.push(structuredClone(args));
      // The adapter stores another number and echoes the original.
      if (wrong) args={entry:{...args.entry,birds:args.entry.birds+1}};
      const r=await atlas.Atlas.submit(args,context);
      if (r.value) receipts.push(r.value);
      return r;
    },
    async find(args,context) {
      const r=await atlas.Atlas.find(args,context);
      receipts.push(r.value);
      return r;
    }
  };
  const open=()=>b.createCensus({db:join(work,"desk.db"),externals:{Atlas}});
  const id="field",read=()=>b.censusViews.v1(client.get(id).state);
  let client=open(),lost=0,reclaimed=0;
  const restart=async()=>{await client.close();client=open();};
  const pump=async()=>{reclaimed+=(await client.runner.pump(id)).abandonedRecovered;};
  try {
    client.create(id,{survey:"lake",species:"tern",gap:1});
    const count=(observer,n)=>client.count(id,{observer,birds:n,species:"tern"});
    count("Agnes",17);
    count("Agnes",birds);
    count("Jules",Math.min(100000,birds+1));
    assert.equal(read().stage,"Sending");
    count("Agnes",999);
    try {await pump();} catch (err) {
      assert.equal(err,atlas.lost);
      lost++;
      await restart();
      await pump();
    }
    assert.equal(lost,Number(write==="interruptAfter"));
    assert.equal(reclaimed,lost);
    if (read().stage==="Checking") await pump();
    const before=read();
    await restart();
    await pump();
    assert.deepEqual(read(),before);
    assert.deepEqual(issued,[{entry}]);
    assert.deepEqual(receipts,[expected]);
    assert.deepEqual(atlas.calls.map(x=>x.method),write==="direct"?["submit"]:["submit","find"]);
    assert.deepEqual(atlas.rows(),[{entry:{...entry,birds:birds+Number(wrong)},accession:"AT-804"}]);
    return before;
  } finally {
    await client.close();
    atlas.close();
    rmSync(work,{recursive:true,force:true});
  }
}

test("corrected counts persist at Atlas before direct reply, timeout and owner loss",async t=>{
  assert.equal(new Set([source,display,recovered]).size,3);
  for (const text of [source,display,recovered]) {
    const {file,dir}=fixture(t,text);
    const {bindings}=await compile(gamma,file);
    for (const n of [0,2,100000]) for (const write of delivery) {
      const actual=await play(bindings,dir,n,write);
      const less=text===display || text===recovered && write!=="direct";
      const value=less?Math.max(0,n-1):n;
      assert.deepEqual(actual,{stage:"Published",accession:"AT-804",birds:{tag:"Some",value}});
    }
  }
});

test("an unchanged queue, receipt and display can still conceal a different Atlas row",async t=>{
  const {file,dir}=fixture(t,source);
  const {bindings}=await compile(gamma,file);
  for (const write of delivery) {
    const actual=await play(bindings,dir,2,write,true);
    assert.deepEqual(actual,{stage:"Published",accession:"AT-804",birds:{tag:"Some",value:2}});
  }
});

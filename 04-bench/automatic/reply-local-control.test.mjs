// There is no policy here. Both replies can reach the caller. A test
// that changes an earlier read as well cannot isolate the receipt bit.
import assert from "node:assert/strict";
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {compile} from "../../compiler/bin/model/load.mjs";
import {localDeliveries} from "../../compiler/bin/model/reply-local-run.mjs";
import {stripped} from "./bare.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

test("unrestricted publication can change just the reply bit without rewriting the earlier read",async t=>{
  const read=name=>stripped("04-bench/exp5-publish/"+name+".gamma");
  const {file,dir}=fixture(t,read("publish"));
  for (const name of ["protocol","indexer"]) writeFileSync(join(dir,name+".gamma"),read(name));
  const {digest}=await compile(gamma,file);
  const r=await localDeliveries(gamma,file,digest,join(dir,"indexer.gamma"));
  assert.equal(r.status,"sampled",r.error);
  const changed=r.examples.filter(e=>e.change?.kind==="reply");
  assert.deepEqual(changed.map(e=>e.slot),[0,1]);
  for (const e of changed) {
    const before=r.examples[e.slot];
    assert.deepEqual(e.history.slice(0,-2),before.history.slice(0,-2));
    assert.deepEqual(e.writer.claim,before.writer.claim);
    assert.deepEqual(e.subject,before.subject);
    assert.equal(e.change.writer.length,1);
    assert.deepEqual(e.change.payload.map(d=>d.path),[["accepted"]]);
    assert.notEqual(e.views.v1.status,before.views.v1.status);
    assert.deepEqual(e.views.v1.revision,before.views.v1.revision);
  }
});

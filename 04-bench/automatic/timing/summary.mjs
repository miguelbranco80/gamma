// Use the independently driven SQLite outcomes as the language-neutral
// requirement. Stronger single-file detection is welcome over time.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join,resolve } from "node:path";
const dir = resolve(process.argv[2]);
const json = file => JSON.parse(readFileSync(join(dir, file)));
const report = (name, kind) => json(name+"-"+kind+"/report.json");
const names = ["safe","same","duplicated","cancelled","race","reversed","tie","label","rare",
  "overflow","early","rareorder","hiddenorder"];
const results = [];
for (const name of names) {
  const played = json(name+"-runs.json");
  const single = report(name, "single");
  const pair = name === "safe" ? undefined : report(name, "pair");
  assert.equal(played.rows.length,18);
  if (name === "safe" || name === "same") {
    assert.equal(played.bad,0);
    assert.equal(single.status,"analyzed");
    if (pair) assert.equal(pair.status,"preserved");
  } else {
    assert.ok(played.bad > 0, name);
    assert.ok(["changed","failed"].includes(pair.status), name+" "+pair.status);
  }
  const orders = single.evidence.orders?.explored;
  const orderCheck = single.evidence.orders?.orderCheck?.checks?.[0]?.status ?? "-";
  if (["rareorder","hiddenorder"].includes(name)) assert.equal(orderCheck,"different");
  if (["safe","same"].includes(name)) assert.equal(orderCheck,"proved");
  const cases = single.evidence.orders?.orderCheck?.outcomes?.cases;
  if (["safe","same","duplicated","early","reversed","tie","label","rare"].includes(name)) {
    const expected = name==="reversed" ? ["Second","Tie","First"] : ["First",name==="tie"?"First":"Tie","Second"];
    assert.deepEqual(cases.map(x=>x.tag),expected,name);
    assert.ok(cases.every(c=>c.status==="proved"));
    if (name==="rare") {
      for (const c of [cases[0],cases[2]]) {
        assert.equal(c.value,undefined);
        assert.equal(c.exception.example.state.value,0);
        const [a,b] = c.exception.example.inputs;
        assert.equal(Math.abs(a-b),60000);
      }
    } else for (const i of [0,2]) {
      assert.equal(cases[i].value,expected[i]==="First"?"B - A":"A - B");
    }
  } else assert.equal(cases,undefined);
  results.push({ edit:name, single:single.status, pair:pair?.status ?? "-",
    incorrect:played.bad, orderChanges:played.races, sampled:orders?.compared ?? "-", sampleDiff:orders?.different ?? "-", orderCheck });
}
console.table(results);
assert.equal(report("safe","policy").status,"bounded");
assert.equal(report("early","policy").status,"counterexample");
assert.equal(report("label","policy").status,"unverified");
const w = report("tie","policy").witnesses.find(w=>w.name==="Reach_can_tie");
console.log("Tie claim",w.status,w.sourceCheck?.status ?? "no source check");
const c = json("claims/report.json");
console.log("Review of the inline claim",c.status);
assert.equal(w.modelStatus,"reached");
assert.equal(w.status,"refuted");
assert.equal(w.sourceCheck.status,"refuted");
assert.equal(c.status,"failed");

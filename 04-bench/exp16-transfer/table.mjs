// Read completed CLI reports. Refuse to count partial suites or changed inputs.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {join} from "node:path";

const read = path => readFileSync(path,"utf8");
const hash = s => createHash("sha256").update(s).digest("hex");
const profiles = ["review","core","temporal","comparison","ordinaryPolicy","corePolicy"];
const dirs = process.argv.slice(2);
assert.equal(dirs.length,3,"Pass the three study directories in stock, charge, build order");
console.log("# Frozen trial by edit\n");
console.log("[Protocol and interpretation](README.md) · [Reader trial](reading.md)\n");
console.log("SQLite counts failing independent scenarios over scenarios run. The next two columns count proved calculation sites over listed sites, then give the single-program verdict. The schedule column gives the temporal invocation verdict. A completed inspection can include a loop or a refuted guess. The two policy columns use the complete original policy and name any violated or refuted invariant. An unverified result can include a concrete counterexample. See the study for failed model paths and missing coverage.\n");
for (const [i,app] of ["stock","charge","build"].entries()) {
  const dir = dirs[i];
  const {variants} = await import("./"+app+"/cases.mjs");
  const runs = JSON.parse(read(join(dir,"oracle.json")));
  assert.deepEqual(runs.map(r=>r.id),variants.map(v=>v.id));
  assert.equal(read(join(dir,"intent.policy")),read(join(import.meta.dirname,app,"intent.policy")));
  console.log("## "+app+"\n");
  console.log("| Edit | Kind | SQLite | Review | Core | Schedule | Two versions | TLC policy | Core policy |");
  console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const [j,{id,kind,ran,failures,sha256}] of runs.entries()) {
    assert.equal(kind,variants[j].kind);
    assert.equal(sha256,hash(variants[j].source));
    assert.equal(sha256,hash(read(join(dir,id,"app.gamma"))));
    const cells = profiles.map(profile=>{
      const r = JSON.parse(read(join(dir,id,profile+".json")));
      if (!r.report) return r.error ?? "no report";
      const {status,evidence,subjects} = r.report;
      if (profile==="review") {
        const a = evidence?.currentEvaluations?.counts;
        if (a) return a.proved+"/"+a.total+" "+status;
      }
      if (profile==="core" && subjects?.length) {
        const rows = subjects[0].questions.filter(q=>q.kind==="evaluation");
        return rows.filter(q=>q.status==="proved").length+"/"+rows.length+" "+status;
      }
      if (profile==="comparison" && evidence?.search?.change?.replayed)
        return status+" (replayed)";
      if (profile==="ordinaryPolicy") {
        const bad = r.report.claims?.filter(c=>c.status==="violated") ?? [];
        if (bad.length) return status+" "+bad.map(c=>c.name.slice(4)).join(", ");
      }
      if (profile==="corePolicy") {
        const bad = subjects?.[0]?.questions.filter(q=>q.kind==="invariant" && q.status==="refuted") ?? [];
        if (bad.length) return status+" "+bad.map(q=>q.label).join(", ");
      }
      return status;
    });
    console.log("| "+[id,kind,failures.length+"/"+ran,...cells].join(" | ")+" |");
  }
  if (i < dirs.length-1) console.log("");
}

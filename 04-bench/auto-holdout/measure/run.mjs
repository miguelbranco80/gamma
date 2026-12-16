// Do not give the verifier a schedule, label or expected value. Read
// the labels only in the scorer, after the raw reports have been saved.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { variants } from "./variants.mjs";

const [mode, name] = process.argv.slice(2);
assert.ok(name && ["single","pair","score"].includes(mode), "run.mjs single|pair|score OUT");
const out = resolve(name);
const hash = s => createHash("sha256").update(s).digest("hex");
const digest = hash(JSON.stringify(variants));
const code = s => hash(s).slice(0,8);
assert.equal(new Set(variants.map(v => code(v.source))).size,10);
assert.equal(digest,"8a4b3ff13e8532ad9ae25f6a2f1917a4e542a2d32dde1a9d8bf9be90d15dd89a");
const gamma = resolve(process.env.GAMMA ?? join(import.meta.dirname,"../../../compiler/bin/gamma"));
const read = file => readFileSync(file,"utf8");
const directory = (mode,v) => join(out,mode,code(v.source));

if (mode !== "score") {
  mkdirSync(out,{recursive:true});
  writeFileSync(join(out,mode+".digest"),digest,{flag:"wx"});
  mkdirSync(join(out,mode));
  for (const v of variants) {
    const cwd = directory(mode,v);
    mkdirSync(cwd);
    writeFileSync(join(cwd,"app.gamma"),v.source);
    if (mode === "pair") writeFileSync(join(cwd,"previous.gamma"),variants[0].source);
    const files = mode === "pair" ? ["previous.gamma","app.gamma"] : ["app.gamma","--recover"];
    const run = spawnSync(gamma,["review",...files,"--out","audit"],{cwd,encoding:"utf8",timeout:200000});
    assert.ifError(run.error);
    assert.equal(run.signal,null);
    writeFileSync(join(cwd,"text"),run.stdout);
    writeFileSync(join(cwd,"error"),run.stderr);
    const r = JSON.parse(read(join(cwd,"audit/report.json")));
    assert.equal(run.status,r.status === "unverified" ? 2 : ["analyzed","preserved"].includes(r.status) ? 0 : 1);
    console.log(mode,code(v.source));
  }
} else {
  function report(mode,v) {
    const dir = directory(mode,v);
    assert.equal(read(join(out,mode+".digest")),digest);
    assert.equal(read(join(dir,"app.gamma")),v.source);
    if (mode === "pair") assert.equal(read(join(dir,"previous.gamma")),variants[0].source);
    const r = JSON.parse(read(join(dir,"audit/report.json")));
    assert.equal(r.files.length,mode === "pair" ? 2 : 1);
    assert.ok(read(join(dir,"text")).startsWith(r.status.toUpperCase()+" "));
    if (mode === "single") assert.equal(r.evidence.recovery.status,"sampled");
    return r;
  }
  const rows = variants.map(v => {
    const single = report("single",v), pair = report("pair",v);
    const e = pair.evidence;
    const via = ["proof","search","sourceReplay"].find(k => e[k]?.change);
    const change = e[via]?.change;
    if (pair.status === "changed") assert.ok(change?.path);
    if (pair.status === "preserved") assert.equal(e.proof.status,"proved");
    return { id:v.id,group:v.group, single:single.status,pair:pair.status,
      proof:e.proof.status, ordinary:e.search?.status, pairedSearch:e.sourceReplay?.status, via, path:change?.path };
  });
  console.log(JSON.stringify({digest,rows},null,2));
}

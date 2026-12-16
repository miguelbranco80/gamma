// Independent inventory of emitted TypeScript and its runtime schemas.
// No decision plan, source parser or collection of proof sites is used to
// select operations. Only compare with reported labels after the scan.
// This checks coverage at the granularity of an event and destination.
// Calculations can share a row. A match can be unsupported, and matching
// labels alone cannot establish that the solver saw the right predicate.
// See evaluation-validators.test.mjs for an independent SQLite oracle.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { API } from "typescript/unstable/sync";
import { SyntaxKind as K } from "typescript/unstable/ast";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { corpus, invoke } from "./bare.mjs";

const gamma = process.env.GAMMA_COMPILER ?? resolve(import.meta.dirname,"../../compiler/bin/gamma");
const get = (obj,k) => obj?.properties?.find(p=>p.name?.text===k)?.initializer;
const tally = xs => Object.fromEntries(Object.entries(Object.groupBy(xs,k=>k)).map(([k,v])=>[k,v.length]));
const normalize = s => s.replace(/_+([^_]?)/g,(_,c)=>c.toUpperCase());
const unwrap = n => n && [K.AsExpression,K.ParenthesizedExpression].includes(n.kind) ? unwrap(n.expression) : n;

function inventory(file,{machine,layout}) {
  const executable = [], required = [], snapshots = [];
  const source = n => file.text.slice(n.pos,n.end).trim();
  // Match a calculation to the destination which must evaluate it.
  // A single decision label can legitimately cover several operations.
  function destination(n, snapshot) {
    let path = "";
    for (let p=n.parent;p;p=p.parent) {
      if (p.kind===K.ConditionalExpression) path = "";
      if (p.kind===K.PropertyAssignment) {
        if (["payload","subject","nextState","value"].includes(p.name.text)) continue;
        path = "."+p.name.text+path;
      }
      if (p.kind===K.VariableDeclaration) {
        if (/^_m\d+$/.test(p.name.text)) return "condition";
        if (p.name.text.startsWith("g$")) return "let "+p.name.text.slice(2)+path;
      }
      if (p.kind===K.ReturnStatement) {
        if (snapshot) return snapshot+path;
        const state = get(get(p.expression,"nextState"),"tag");
        if (state) return state.text+path;
      }
      if (p.kind===K.CallExpression && ["outboxCmds.push","emits.push","transfers.push"].includes(source(p.expression))) {
        const v = p.arguments[0];
        return (get(v,"operation")??get(v,"kind")).text+path;
      }
      if (p.kind===K.IfStatement) return "condition";
    }
    throw Error("Unknown generated destination "+source(n));
  }
  function walk(n,section,from=null,events=[null],owner) {
    if (n.kind === K.FunctionDeclaration) {
      const name = n.name.text;
      owner = name;
      section = name.startsWith("$fn$") ? "helper" : name.startsWith("assert") ? "refinement" :
        name.startsWith("migrate") ? "upgrade" : "client";
    }
    if (n.kind === K.VariableDeclaration) {
      const name = n.name.text;
      if (name?.endsWith("Views")) section = "view";
      if (name?.startsWith("$lib$")) { section = "helper"; owner = name; }
      if (name?.endsWith("Machine")) section = "machine";
    }
    if (section==="helper" && n.kind===K.MethodDeclaration) owner += "."+n.name.text;
    if (section==="view" && n.kind===K.MethodDeclaration) owner = n.name.text;
    if (["view","upgrade"].includes(section) && n.kind===K.CaseClause &&
        ["old.tag","$snapshot.tag"].includes(source(n.parent.parent.expression))) from = n.expression.text;
    if (section === "machine" && n.kind === K.MethodDeclaration &&
        ["init","step"].includes(n.name.text)) section = "decision";
    if (section === "decision" && n.kind === K.CaseClause && n.parent.kind === K.CaseBlock) {
      const test = source(n.parent.parent.expression);
      if (test === "state.tag") from = n.expression.text;
      if (test === "event.kind") {
        const cases = n.parent.clauses;
        let i = cases.findIndex(c=>c.pos===n.pos);
        assert.ok(i >= 0);
        events = [n.expression.text];
        while (i && !cases[--i].statements.length) events.push(cases[i].expression.text);
      }
    }

    function expect(kind,label,via) {
      for (const event of events) required.push({from,event,kind,label,via});
    }
    // Count possible constrained leaves in this typed destination.
    // An inline tag can exclude an arm. A variable cannot.
    function fields(type,value,name,via) {
      if (type == null) return;
      if (value && [K.AsExpression,K.ParenthesizedExpression].includes(value.kind))
        return fields(type,value.expression,name,via);
      if (value?.kind === K.CallExpression && source(value.expression).startsWith("$fn$"))
        via = source(value.expression).slice(4);
      if (typeof type==="string") {
        if (["Nat","Duration","AttemptId"].includes(type)) expect("value",name,via);
        else if (Object.hasOwn(layout.types,type)) fields(layout.types[type],value,name,via);
        else assert.ok(["Bool","Int","String","Instant"].includes(type),type);
        return;
      }
      const [tag,data] = type;
      if (tag==="refined") expect("value",name,via);
      else if (tag==="record") {
        for (const [key,child] of Object.entries(data))
          fields(child,get(value,key),name+"."+key,via && via+"."+key);
      } else {
        const selected = get(value,"tag")?.text;
        const arms = tag==="Option" ? {Some:data} : tag==="Result" ? {Ok:data,Err:type[2]} : data;
        assert.ok(["Option","Result","variants"].includes(tag),tag);
        for (const [arm,child] of Object.entries(arms)) if (!selected || selected===arm)
          fields(child,get(value,"value"),name+"."+arm,via && via+"."+arm);
      }
    }
    if (n.kind===K.CallExpression) {
      const f = source(n.expression);
      const op = f==="$arith" ? "arithmetic" :
        f.startsWith("$fn$") || f.startsWith("$lib$") ? "helper" :
        ["$values.value","$values.check"].includes(f) ? "typedCheck" :
        f.startsWith("assert") ? "refinement" :
        f==="allocAttemptId" ? "allocate" : f==="$assertClose" ? "close" : null;
      if (op) executable.push({op,f,section,owner,from,events});
      if (["view","upgrade"].includes(section) && ["arithmetic","helper"].includes(op)) {
        const via = op==="helper" && f.startsWith("$fn$") ? f.slice(4) : undefined;
        snapshots.push({section,owner,from,kind:op,label:destination(n,from),via});
      }
      if (section==="decision" && ["arithmetic","helper"].includes(op)) {
        const helper = op==="helper" && f.startsWith("$fn$") ? f.slice(4) : undefined;
        expect(op,destination(n),helper);
      }
      if (section==="decision" && ["outboxCmds.push","emits.push","transfers.push"].includes(f)) {
        const v = n.arguments[0], mode = get(v,"kind").text;
        const name = get(v,"operation")?.text ?? mode;
        const spec = layout.operations[name];
        if (f==="outboxCmds.push") expect("timeout",name+".timeout");
        if (mode==="reply") {
          fields(spec.payload,get(v,"subject"),"reply subject");
          fields(Object.values(spec.replies)[0],get(v,"value"),"reply");
        } else fields(spec.payload,get(v,mode==="call" ? "subject" : "payload"),name);
      }
    }
    if (section==="decision" && n.kind===K.ReturnStatement) {
      const next = get(n.expression,"nextState"), tag = get(next,"tag")?.text;
      if (tag) fields(layout.states[machine.version][tag],get(next,"value"),tag);
      for (const timer of unwrap(get(n.expression,"timers"))?.elements??[]) expect("timer","arm "+get(timer,"name").text);
    }
    n.forEachChild(c=>walk(c,section,from,events,owner));
  }
  walk(file,"module");
  return {executable,required,snapshots};
}

// Count the instructions in a helper body once per emitted module,
// keeping arithmetic used only by upgrades or views out of decisions.
function reachability(calls) {
  function reachableFrom(section) {
    const names = new Set(calls.filter(c=>c.section===section && c.op==="helper").map(c=>c.f));
    for (const name of names)
      for (const c of calls) if (c.owner===name && c.section==="helper" && c.op==="helper") names.add(c.f);
    return names;
  }
  const decisions = reachableFrom("decision"), upgrades = reachableFrom("upgrade"), views = reachableFrom("view");
  return calls.filter(c=>c.op==="arithmetic").map(c=>{
    if (c.section!=="helper") return c.section;
    if (decisions.has(c.owner)) return "decision";
    if (upgrades.has(c.owner)) return "upgrade";
    return views.has(c.owner) ? "view" : "uncalled";
  });
}

const dir = mkdtempSync(join(tmpdir(),"gamma-audit-"));
try {
  const files = corpus(join(dir,"src")).filter(s=>s.executable);
  const build = i => join(dir,i+".ts");
  const config = join(dir,"tsconfig.json");
  writeFileSync(config,JSON.stringify({compilerOptions:{noLib:true,noResolve:true},include:["*.ts"]}));
  for (const [i,{file}] of files.entries()) {
    const result = invoke(dir,gamma,["build",join(dir,"src",file),build(i),"--runtime-import",
      new URL("../../runtime/src/index.ts",import.meta.url).href]);
    assert.equal(result.status,0,result.stderr);
  }
  const all = [];
  const api = new API({cwd:dir});
  try {
    const ts = api.updateSnapshot({openProjects:[config]}).getProject(config).program;
    for (const [i,{file}] of files.entries()) {
      const path = join(dir,"src",file), p = await program(gamma,path);
      const collected = inventory(ts.getSourceFile(build(i)),p);
      const facts = sourceFacts(gamma,path);
      assert.equal(facts.digest,p.info.digest);
      const sites = facts.evaluation.sites;
      const used = new Set();
      for (const dst of collected.required) {
        const name = s => normalize(s.label);
        const calculation = ["arithmetic","helper"].includes(dst.kind);
        const here = sites.filter(s => s.event===dst.event && s.from===dst.from &&
          (calculation ? ["expression","timeout","value"].includes(s.kind) :
            !used.has(s) && (s.kind===dst.kind || (dst.kind==="value" && s.kind==="validator"))));
        const hit = here.find(s=>name(s)===normalize(dst.label)) ??
          (dst.via && here.find(s=>name(s)===normalize(dst.via) ||
            (calculation && name(s).startsWith(normalize(dst.via)+"."))));
        if (hit) {
          dst.match=hit;
          if (!calculation) used.add(hit);
        }
      }
      const snapshotSites = facts.snapshotEvaluation?.sites ?? [];
      for (const dst of collected.snapshots) {
        const view = dst.section==="view";
        dst.match = snapshotSites.find(s=>s.from===dst.from && ["expression","value"].includes(s.kind) &&
          (view ? s.event==="view "+dst.owner : s.event.startsWith("migrate ")) &&
          (normalize(s.label).endsWith("."+normalize(dst.label)) ||
            (dst.via && normalize(s.label).startsWith(normalize(dst.via)+"."))));
      }
      all.push({file,...collected,sites,snapshotSites});
    }
  } finally { api.close(); }
  const expected = all.flatMap(x=>x.required);
  const calls = all.flatMap(x=>x.executable);
  const rows = all.flatMap(x=>x.sites);
  const snapshotRows = all.flatMap(x=>x.snapshotSites);
  const snapshotCalls = all.flatMap(x=>x.snapshots);
  const missing = expected.concat(snapshotCalls).filter(d=>!d.match);
  for(const r of all){
    const m=r.required.concat(r.snapshots).filter(d=>!d.match);
    if (m.length) console.log(r.file,m.length,[...new Set(m.map(v=>v.label))]);
  }
  console.log("programs",files.length,"lexical",tally(calls.map(c=>c.section+"/"+c.op)));
  console.log("arithmetic by caller",tally(all.flatMap(r=>reachability(r.executable))));
  console.log("expected",tally(expected.map(x=>x.kind)),tally(expected.map(x=>x.match?.status??"unmatched")));
  console.log("sites",rows.length,tally(rows.map(s=>s.kind)),tally(rows.map(s=>s.status)));
  console.log("snapshot calls",tally(snapshotCalls.map(c=>c.section+"/"+c.kind)),
    "sites",snapshotRows.length,tally(snapshotRows.map(s=>s.status)));
  if (process.argv[2]) writeFileSync(process.argv[2],JSON.stringify(all,null,2)+"\n",{flag:"wx"});
  // Detect scanner drift if the TS emitter changes its conventions.
  for (const kind of ["timer","timeout","value","helper","arithmetic"]) {
    const n = expected.filter(d=>d.kind===kind).length;
    assert.ok(n>0,"No emitted "+kind+" occurrences");
    if (kind==="timer" || kind==="timeout") assert.equal(n,rows.filter(s=>s.kind===kind).length,kind);
  }
  for (const scope of ["view","upgrade"]) assert.ok(snapshotCalls.some(c=>c.section===scope),"No "+scope+" calls");
  assert.equal(missing.length,0,"Emitted destinations without matching evaluation labels");
} finally {
  rmSync(dir,{recursive:true,force:true});
}

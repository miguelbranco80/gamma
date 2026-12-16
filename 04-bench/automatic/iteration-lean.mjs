// Lift one exact decision cycle into an arbitrary number of turns.
// Recompile the ordinary program. The integer keys below intern complete
// JSON values by equality. No user-provided code goes into the Lean file.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { checkIteration } from "../../compiler/bin/model/iteration.mjs";
import { hash, json } from "../../compiler/bin/model/load.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";

const compiler = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const pin = "dbd8862d8c740c1024306e54cb243a28e4f9a5fb34117dc363a523a67f56a845";
const local = resolve(import.meta.dirname,"../../tools/lean-4.22.0/bin/lean");
const lean = process.env.LEAN ?? (existsSync(local) ? local : "lean");
const normal = (_,v) => {
  if (typeof v === "symbol") throw Error("Fresh ID in live data");
  return v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)) : v;
};

export async function capture(file,proof) {
  const p = await program(compiler,file,await program(compiler,file));
  checkIteration(compiler,p,proof);
  const { machine } = p;
  const plan = inductionPlan(compiler,file,proof.program);
  const { context,queue } = proof;
  const dictionary = [];
  function key(value) {
    const text = JSON.stringify(value,normal);
    const index = dictionary.indexOf(text);
    return index < 0 ? dictionary.push(text)-1 : index;
  }
  // Record the actual output again, independently of the next row.
  // Only the transport token may differ from its earlier stored value.
  const rows = proof.word.map(({ state,command,reply }) => {
    const kind = command.kind + "::" + reply.tag;
    const h = plan.handlers.find(h => h.from === state.tag && h.event === kind);
    const id = 71, at = 11771, marker = Symbol("allocated");
    const event = { kind,attemptId:id,claimGen:1,payload:reply.value };
    let allocations = 0;
    const result = machine.step(state,event,() => { allocations++; return marker; },at,context);
    const { attemptId,...nextCommand } = result.outboxCmds[0];
    const issued = attemptId === marker ? "fresh" : attemptId === id ? "incoming" :
      attemptId === at ? "clock" : "literal";
    const extra = result.emits.length + result.timers.length + (result.transfers?.length ?? 0) +
      result.cancelledAttempts.length + Number(!!result.deferred) + Number(command.safeUntilMs != null);
    return {
      input:key([state,command,context,queue]), answer:key([kind,reply]),
      output:key([result.nextState,nextCommand,context,queue]), issued, allocations,
      requests:result.outboxCmds.length, extra, readsId:h.ambient.bind !== null,
      readsClock:h.ambient.clock !== null, cancels:h.ambient.cancel !== null,
    };
  });
  return { program:proof.program, certificate:proof.digest, dictionary:dictionary.map(s=>JSON.parse(s)), rows };
}

function row(e) {
  const numbers = [e.input,e.answer,e.output,e.allocations,e.requests,e.extra];
  const flags = [e.readsId,e.readsClock,e.cancels];
  assert.ok(numbers.every(n => Number.isSafeInteger(n) && n >= 0));
  assert.ok(flags.every(x => typeof x === "boolean"));
  const origin = { fresh:".fresh",incoming:".incoming",clock:".clock",literal:".literal 0" };
  assert.ok(Object.hasOwn(origin,e.issued));
  return "⟨" + [...numbers.slice(0,3),origin[e.issued],...numbers.slice(3),...flags].join(", ") + "⟩";
}

export function prove(out,cases) {
  mkdirSync(out);
  const src = readFileSync(join(import.meta.dirname,"Iteration.lean.in"),"utf8");
  assert.equal(hash(src),pin,"Review changes to the cycle theorem");
  const labels = [];
  assert.ok(cases.length > 0 && cases.length <= 64);
  let code = src;
  for (const [i,{rows}] of cases.entries()) {
    assert.ok(rows.length > 0 && rows.length <= 24);
    const n = rows.length, data = "word"+i, name = "repeat"+i;
    labels.push(name);
    code += "\ndef " + data + " : List Edge := [\n  " + rows.map(row).join(",\n  ") + "]\n";
    const start = rows[0].input;
    code += "theorem " + name + " (n id : Nat) (clock : Nat → Nat) :\n" +
      "    run clock " + start + " id (turns " + data + " n) =\n" +
      "    some ⟨" + start + ", id + n * " + n + ", schedule id (turns " + data + " n)⟩ :=\n" +
      "  repeatable " + data + " " + start + " rfl n id clock\n#print axioms " + name + "\n";
  }
  assert.doesNotMatch(code,/\b(?:axiom|unsafe|sorry|native_decide|admit|assume)\b/);
  const version = spawnSync(lean,["--short-version"],{ encoding:"utf8",timeout:10000 });
  assert.ifError(version.error);
  assert.equal(version.status,0);
  assert.equal(version.stdout.trim(),"4.22.0");
  const tables = JSON.stringify(cases,null,2)+"\n";
  writeFileSync(join(out,"tables.json"),tables);
  writeFileSync(join(out,"Iteration.lean"),code);
  const r = spawnSync(lean.includes("/") ? resolve(lean) : lean,["-DwarningAsError=true","-j1","Iteration.lean"],
    { cwd:out,encoding:"utf8",timeout:60000,maxBuffer:1024*1024 });
  assert.ifError(r.error);
  const log = r.stdout+r.stderr;
  writeFileSync(join(out,"lean.log"),log);
  assert.equal(r.status,0,"Lean rejected a cycle. See lean.log");
  assert.deepEqual(log.trim().split(/\r?\n/),labels.map(n=>"'"+n+"' does not depend on any axioms"));
  const result = { lean:"4.22.0",theorems:labels,axioms:[],template:pin,tables:hash(tables),source:hash(code),
    scope:"Captured decision rows under the recorded answers and abstract fresh IDs. Trusts the compiler, extraction and input independence checks. No reachability, storage or recipient claim." };
  writeFileSync(join(out,"report.json"),JSON.stringify(result,null,2)+"\n");
  return result;
}

if (resolve(process.argv[1]) === resolve(import.meta.filename)) {
  assert.equal(process.argv.length,5,"usage: node iteration-lean.mjs PROGRAM REVIEW_JSON NEW_DIR");
  const [, , file,report,out] = process.argv;
  const cycle = json(report).evidence?.recurrence?.iteration;
  assert.equal(cycle?.status,"proved","Need a closed decision cycle in the review");
  const result = prove(out,[await capture(file,cycle.proof)]);
  console.log(result.theorems[0],"·",result.scope);
}

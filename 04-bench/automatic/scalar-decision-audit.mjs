// Optional check of successful scalar decisions against their SMT relation.
// With Node 24 and Z3 on PATH, run npm run build:compiler and then
//   node 04-bench/automatic/scalar-decision-audit.mjs
//
// We choose typed arguments, states and events independently. The actual
// generated decision supplies the destination, updates and ordered sends.
// A successful decision must fit at least one symbolic route on exactly
// those inputs. A trap supplies no successful outcome to compare. A missing
// projection supplies no constraint. We do not assume the chosen state or
// the reply is reachable from startup. Reachability needs separate evidence.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ArithmeticError } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const source = `module Numerical
version 1
type Txt = String
type Whole = Int
type Order { id: Txt, n: Whole, bit: Bool }
type Answer { row: Order, opt: Option<Order>, result: Result<Order, Int> }
external D {
  send readonly ask(row: Order, timeout: Duration) -> Reply(Answer) | TimedOut
  send buy(row: Order, timeout: Duration) -> Ok | TimedOut | UncertainCrash
}
fn rem(n: Int, d: Int) -> Int { n - (n / d) * d }
fn andNot(a: Bool, b: Bool) -> Bool { a && !b }
fn edit(r: Order, s: Order) -> Order { let n = r.n let r = s r with { n: n } }
fn pick(a: Order, b: Order, f: Bool) -> Order { if f { a } else { b } }
states v1 { S(Order) terminal End }
machine Numerical(a: Order, b: Order) uses D {
  init(seed: Order) => { send D.ask(seed, timeout: 1s) enter S(seed) }
  state S(s) {
    on D.ask::Reply(v) => @BODY
    on D.ask::TimedOut => enter End
    ignore D.buy::Ok
    ignore D.buy::TimedOut
    ignore D.buy::UncertainCrash
  }
}`;
const send = (order,saved = "s") => "{ send D.buy(" + order + ", timeout: 1s) stay S(" + saved + ") }";
const adjust = (n,bit = "s.bit",id = "a.id") => send("s with { n: " + n + ", bit: " + bit + ", id: " + id + " }");
const bodies = {
  seed: send("s"),
  shadow: "{ let a = b let b = a let s = b send D.buy(s, timeout: 1s) stay S(a) }",
  explicit: "{ let b = edit(a,b) let old = a let a = v.row send D.buy(pick(b,a,s.bit), timeout: 1s) stay S(old) }",
  helper: send("edit(b,s)","edit(a,v.row)"),
  branch: send("if a.bit { s } else { s with { n: b.n } }","if s.id == a.id { v.row } else { a }"),
  opaque: send('if a.id + b.id == "xx" { s } else { s with { n: b.n } }',"edit(b,s)"),
  many: `{
      if let Some(a) = v.opt { send D.buy(a, timeout: 1s) } else { send D.buy(v.row, timeout: 1s) }
      if let Ok(s) = v.result { send D.buy(edit(a,s), timeout: 1s) }
      send D.buy(s, timeout: 1s) stay S(v.row)
    }`,
  case: "match v.opt { Some(s) => " + send("s") + " None => " + send("b","v.row") + " }",
  subcase: "match v.opt { Some(s) => match v.result { Ok(s) => " + send("s") + " Err(n) => " +
    send("s with { n:n }","v.row") + " } None => " + send("b","v.row") + " }",
  opaqueVariant: 'match (if s.id + b.id == "xy" { Some(a) } else { Some(b) }) { Some(a) => ' +
    send("a","a") + " None => " + send("b") + " }",
  shadowVariant: "match Some(v.row) { Some(v) => " + send("v","v") + " None => " + send("a") + " }",
  conditional: "if s.bit && a.n / s.n > -1 " + send("s") + " else " + send("a","a"),
};
const arithmetic = [
  "a.n + b.n", "s.n - b.n", "-s.n", "s.n * a.n", "s.n / b.n", "rem(s.n,b.n)",
  "if b.n == 0 { 0 } else { rem(s.n,b.n) }", "if s.id == b.id { a.n } else { b.n }",
  "if s.n < b.n { a.n } else { b.n }", "if a.bit || s.n == 0 { 1 } else { 3 / s.n }",
  "now / 3", "now + 1", "a.n / -3", "3 / a.n", "1 / (s.n - 1)", "(s.n * s.n) / b.n",
];
const tests = [
  "a.bit != s.bit", "a.id == b.id", 'a.id == "x"', 'a.id != "😀"', "andNot(a.bit,s.bit)",
  "a.n == b.n", "a.n < s.n", "a.n / 3 == b.n", "a.n == 0 || 100 / a.n < 0",
  "if s.bit { a.bit } else { b.bit }", "if s.id == a.id { true } else { false }",
];
const strings = [
  "a.id", 'if s.bit { a.id } else { "😀" }', 'if s.id == a.id { "x" } else { "" }',
  'if a.id == "x" { b.id } else { a.id }', "a.id + b.id",
];
for (const [i,x] of arithmetic.entries()) bodies["arithmetic" + i] = adjust(x);
for (const [i,x] of tests.entries()) bodies["test" + i] = adjust("a.n",x);
for (const [i,x] of strings.entries()) bodies["text" + i] = adjust("b.n","s.bit",x);

const ids = ["x","y","","😀","\u0000"];
const numbers = [0,1,-1,2,-2,3,-3,4,-4,11,-11,5501,-5501,Number.MAX_SAFE_INTEGER,Number.MIN_SAFE_INTEGER];
const orders = Array.from({ length:2 * numbers.length },(_,i) =>
  ({ id:ids[i % ids.length], n:numbers[i % numbers.length], bit:i % 2 === 0 }));
function* examples() {
  for (const some of [false,true]) for (const ok of [true,false]) {
    const shift = Number(some) + 2 * Number(!ok);
    for (const [j,a] of orders.entries()) {
      const b = orders[(7*j+1) % orders.length], seed = orders[(11*j+shift) % orders.length];
      const row = orders[(3*j+13) % orders.length];
      const opt = some ? { tag:"Some", value:b } : { tag:"None" };
      const result = ok ? { tag:"Ok", value:a } : { tag:"Err", value:a.n };
      yield { start:{ a,b }, init:{ seed }, saved:seed, input:{ row,opt,result }, now:numbers[(j*7+1) % numbers.length] };
    }
  }
}

// Tags are concrete. Only a slot underneath the *other* constructor is
// unconstrained. All ordinary field names here are already wire names.
function read(scope, path) {
  let v = scope;
  for (const key of path.split(".")) {
    if (key === "#isSome") v = v.tag === "Some";
    else if (key === "#isOk") v = v.tag === "Ok";
    else if (key.startsWith("#")) {
      if (v.tag !== key.slice(1)) return undefined;
      v = v.value;
    } else v = v[key];
    assert.notEqual(v,undefined,path);
  }
  return v;
}

// Share one string dictionary between inputs and outputs. Each unknown
// string gets its own fresh atom, never a solver expression.
function relation(plan,h,data,out) {
  const dictionary = [...plan.strings];
  function literal(x) {
    if (typeof x === "string") {
      if (!dictionary.includes(x)) dictionary.push(x);
      return String(dictionary.indexOf(x));
    }
    assert.ok(Number.isSafeInteger(x) || typeof x === "boolean");
    return x < 0 ? "(- " + (-x) + ")" : String(x);
  }
  function facts(terms,scope) {
    const tests = [];
    for (const [key,term] of Object.entries(terms)) {
      const v = read(scope,key);
      if (v !== undefined) tests.push("(= " + term + " " + literal(v) + ")");
    }
    return tests;
  }
  // A conditional send can be absent. Require every actual command in
  // order, with the arguments prescribed by its active site.
  function sends(sites,i = 0,j = 0) {
    if (i === sites.length) return j === out.outboxCmds.length ? "true" : "false";
    const s = sites[i], cmd = out.outboxCmds[j];
    const skip = "(and (not " + s.when + ") " + sends(sites,i+1,j) + ")";
    if (s.operation !== cmd?.kind) return skip;
    const match = [s.when, ...facts(s.fields,{ sent:cmd.payload }), sends(sites,i+1,j+1)];
    return "(or " + skip + " (and " + match.join(" ") + "))";
  }
  const routes = h.routes.filter(r => r.to === out.nextState.tag && r.entered === out.entered);
  assert.ok(routes.length);
  const alternatives = routes.map(r => {
    const path = [r.when,...facts(r.updates,{ saved:out.nextState.value }),sends(r.sends)];
    return "(and " + path.join(" ") + ")";
  });
  const all = [h.domain,...facts(h.vars,data),"(or " + alternatives.join(" ") + ")"];
  return "(push 1)\n(assert (and " + all.join(" ") + "))\n(check-sat)\n(pop 1)\n";
}

const counts = { programs:0, initial:0, successful:0, trapped:0, models:0, controls:0 };
async function check(file,name,body) {
  writeFileSync(file,source.replace("@BODY",body));
  const { bindings:{ numericalMachine:m },digest } = await compile(gamma,file);
  const plan = inductionPlan(gamma,file,digest);
  const h = plan.handlers.find(x => x.event === "D.ask::Reply");
  assert.ok(h);
  const checks = [];
  function expect(handler,data,out,status = "sat") {
    checks.push({ status,data,query:relation(plan,handler,data,out) });
  }
  for (const data of examples()) {
    let seq = 0;
    const args = { ...data.start,...data.init };
    m.protocol.arguments(args);
    const context = m.extractContext(args);
    m.protocol.context(context);
    if (name === "seed") {
      const initial = m.init(args,() => ++seq,data.now,context);
      m.protocol.decision(m.version,initial,context);
      expect(plan.handlers[0],data,initial);
      counts.initial++;
    }
    const event = { kind:"D.ask::Reply",payload:data.input };
    const state = { tag:"S",value:data.saved };
    m.protocol.state(m.version,state);
    m.protocol.event(event);
    let out;
    try { out = m.step(state,event,() => ++seq,data.now,context); }
    catch (error) {
      if (!(error instanceof ArithmeticError)) throw error;
      counts.trapped++;
      continue;
    }
    m.protocol.decision(m.version,out,context);
    expect(h,data,out);
    counts.successful++;
    if (name === "seed" && !counts.controls) {
      // Falsify this audit itself. Neither a changed argument nor a changed
      // state can agree with the seed case on the original input.
      const changedCommand = structuredClone(out);
      changedCommand.outboxCmds[0].payload.row = { ...data.saved,n:42 };
      expect(h,data,changedCommand,"unsat");
      const changedState = structuredClone(out);
      changedState.nextState.value = { ...data.saved,bit:!data.saved.bit };
      expect(h,data,changedState,"unsat");
      counts.controls += 2;
    }
  }
  const input = plan.smt + checks.map(x => x.query).join("");
  const z3 = spawnSync("z3",["-in","-smt2","-T:15"],{ input,encoding:"utf8",timeout:20000 });
  if (z3.error) throw z3.error;
  assert.equal(z3.status,0,z3.stderr || z3.stdout.slice(0,240));
  const results = z3.stdout.trim().split(/\r?\n/);
  assert.equal(results.length,checks.length);
  for (const [i,answer] of results.entries()) {
    const { data,status } = checks[i];
    assert.equal(answer,status,name + " on " + JSON.stringify(data));
    if (status === "sat") counts.models++;
  }
  counts.programs++;
}

const dir = mkdtempSync(join(tmpdir(),"gamma-decisions-"));
try {
  for (const [name,body] of Object.entries(bodies)) await check(join(dir,name + ".gamma"),name,body);
} finally { rmSync(dir,{ recursive:true,force:true }); }
assert.deepEqual(counts,{ programs:44, initial:120, successful:5154, trapped:126, models:5274, controls:2 });
console.log("Scalar decision audit",counts);

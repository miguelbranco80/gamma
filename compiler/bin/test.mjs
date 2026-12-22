#!/usr/bin/env node
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile, hash, read, requireThat, same } from "./model/load.mjs";
import { scenarios } from "./scenarios.mjs";

async function program(compiler,file) {
  const {bindings,digest} = await compile(compiler,file);
  const machines = Object.keys(bindings).filter(k => k.endsWith("Machine") && bindings[k]?.protocol && bindings[k]?.step);
  requireThat(machines.length === 1, file+" must define a machine or task");
  const [key] = machines;
  return {file,digest,machine:bindings[key],views:bindings[key.slice(0,-7)+"Views"] ?? {},key:bindings.gammaEntry?.model?.key};
}

function subset(actual,want) {
  if (!want || typeof want !== "object" || Array.isArray(want)) return same(actual,want);
  return !!actual && typeof actual === "object" && !Array.isArray(actual) &&
    Object.keys(want).every(key => Object.hasOwn(actual,key) && subset(actual[key],want[key]));
}

function check(s,store,{runner,def,id}) {
  const state = runner.getState(id).state;
  if (s.what === "state") return requireThat(state.tag === s.tag,"Expected "+s.tag+", got "+state.tag);
  if (s.what === "view") {
    requireThat(Object.hasOwn(def.views,s.view),"No view "+s.view);
    const actual = def.views[s.view](state);
    return requireThat(same(actual,s.value),"Expected "+s.view+" = "+JSON.stringify(s.value)+", got "+JSON.stringify(actual));
  }
  if (s.kind) requireThat([...def.machine.inputs.replies].some(name => name.startsWith(s.kind+"::")), "Unknown request "+s.kind);
  const rows = store.db.prepare("SELECT kind,status,payload_json FROM outbox WHERE instance_id=? ORDER BY attempt_id")
    .all(id).filter(row => !s.kind || row.kind === s.kind);
  if (s.what === "count") return requireThat(rows.length === s.count,"Expected "+s.count+" "+s.kind+" requests, got "+rows.length);
  const active = rows.filter(row => row.status === "Pending" || row.status === "Dispatched");
  if (s.what === "no_pending") return requireThat(!active.length,"Still pending "+active.map(row => row.kind).join(", "));
  requireThat(active.some(row => subset(JSON.parse(row.payload_json),s.payload ?? {})),
    "Expected pending "+s.kind+" "+JSON.stringify(s.payload ?? {})+", got "+JSON.stringify(active.map(r => JSON.parse(r.payload_json))));
}

// The adapter suspends actual pump calls. Resolving an answer goes through
// the normal protocol, generation, ownership, dispatch and transaction checks.
async function schedule([source,peer],steps) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-scenario-"));
  const dbPath = join(dir,"test.sqlite"), actors = new Map(), allow = [], held = new Set(), rounds = new Set();
  const abandoned = new Error("test adapter stopped");
  let boot = 0, now = 0, event = 0, store, queue, current, failure, line, assertions = 0;
  const effects = {
    execEmit() {}, // Scenarios observe durable state and commands only.
    execSend(claim) {
      const call = {...Promise.withResolvers(),claim};
      held.add(call);
      return call.promise.finally(() => held.delete(call));
    }
  };
  function open() {
    store = new SqliteGammaStore({dbPath,bootId:String(++boot),nowMs:()=>now});
    if (peer) queue = store.linkWriter(source.machine,peer.machine,(subject,evidence) =>
      allow.some(a => same(subject,a.subject) && same(evidence,a.evidence)));
    for (const actor of actors.values()) actor.runner = createRunner(actor.def.machine,store,effects);
  }
  async function close() {
    for (const call of held) call.reject(abandoned);
    await Promise.all(rounds);
    store?.close();
    store = undefined;
    if (failure) throw failure;
  }
  function select(alias,def,id) {
    requireThat(!actors.has(alias),"Duplicate instance "+alias);
    current = {id,def,runner:createRunner(def.machine,store,effects)};
    actors.set(alias,current);
  }
  async function settle() { await tick(); if (failure) throw failure; }
  async function pump() {
    const round = current.runner.pump(current.id).catch(error => {
      if (error !== abandoned) failure ??= error;
    }).finally(() => rounds.delete(round));
    rounds.add(round);
    await settle();
  }
  async function reply(s) {
    requireThat(!["UncertainCrash","Expired"].includes(s.tag),"Use pump and restart for crashes or advance for expiry");
    const matches = () => [...held].filter(({claim:c}) => c.instanceId === current.id && c.kind === s.kind && store.ownsClaim(c));
    if (!matches().length) await pump();
    const calls = matches();
    requireThat(calls.length === 1,"Expected one active handoff for "+s.kind+", got "+calls.length);
    const answer = {tag:s.tag,...(Object.hasOwn(s,"value") && {value:s.value})};
    current.def.machine.protocol.reply(s.kind,answer);
    calls[0].resolve(answer);
    await settle();
    requireThat(!store.ownsClaim(calls[0].claim),"Reply was not accepted for "+s.kind);
  }
  try {
    open();
    for (const s of steps) {
      line = s.line;
      if (s.op === "start") {
        const id = source.key ? s.args[source.key] : s.id;
        select(s.id,source,id);
        requireThat(current.runner.create(id,s.args).accepted,"Instance already exists");
      } else if (s.op === "allow") {
        requireThat(queue,"allow requires a local Writer");
        allow.push(s);
      } else if (s.op === "select") {
        current = actors.get(s.id);
        requireThat(current,"Unknown instance "+s.id);
      } else if (s.op === "flush") {
        requireThat(queue,"flush requires a local Writer");
        const id = queue.flush();
        requireThat(id,"No queued work");
        select(s.id,peer,id);
      } else {
        requireThat(current,"Start an instance first");
        if (s.op === "send") {
          requireThat(current.def.machine.inputs.events.has(s.kind),"Unknown user event "+s.kind);
          const acc = current.runner.dispatch(current.id,{kind:s.kind,payload:s.payload,eventId:"event-"+(++event)});
          requireThat(acc.accepted,"Event rejected "+s.kind);
        } else if (s.op === "reply") await reply(s);
        else if (s.op === "expect") { check(s,store,current); assertions++; }
        else {
          if (s.op === "advance") {
            now += s.ms;
            requireThat(Number.isSafeInteger(now),"Clock overflow");
          }
          if (s.op === "restart") { await close(); open(); }
          await pump();
        }
      }
    }
    return {assertions};
  } catch (error) {
    throw new Error("line "+line+" · "+error.message);
  } finally {
    try { await close(); } finally { rmSync(dir,{recursive:true,force:true}); }
  }
}

export async function runScenarios(compiler,file) {
  const parsed = scenarios(file);
  const programs = await Promise.all(parsed.uses.map(x => program(compiler,x)));
  requireThat(programs[0].machine.local?.role !== "writer" &&
    (programs[0].machine.local?.role === "task") === (programs.length === 2),
    "Use the caller first, then its local Writer if required");
  const report = {status:"passed",file,digest:hash(read(file)),programs:programs.map(({file,digest})=>({file,digest})),
    cases:parsed.cases.length,orders:0,assertions:0,tests:[]};
  for (const {id,schedules} of parsed.cases) {
    for (const steps of schedules) {
      try {
        const result = await schedule(programs,steps);
        report.assertions += result.assertions;
        report.orders++;
      } catch (e) {
        return {...report,status:"failed",example:{id,error:e.message,order:steps.map(s=>s.line)}};
      }
    }
    report.tests.push({id,orders:schedules.length});
  }
  return report;
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const [compiler,file,...args] = process.argv.slice(2);
  const json = args.includes("--json");
  try {
    requireThat(args.length === Number(json),"Usage: gamma test FILE.test.gamma [--json]");
    const report = await runScenarios(compiler,file);
    const x = report.example;
    console.log(json ? JSON.stringify(report) : x ? file+" · "+x.id+" · "+x.error+" (lines "+x.order.join(", ")+")" :
      "Passed "+report.cases+" tests · "+report.orders+" orders · "+report.assertions+" assertions on SQLite");
    if (x) process.exitCode = 1;
  } catch (error) {
    if (json) console.log(JSON.stringify({status:"invalid",error:error.message}));
    else console.error("gamma test · "+error.message);
    process.exitCode = 2;
  }
}

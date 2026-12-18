// An independent admission check. A satisfying model is an exchange that
// passed a generated guard. Only a separate history can show a saved call.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ArithmeticError, ContractError, ProtocolError, RefinementError } from "../../../runtime/src/index.ts";
import { hash, requireThat, same } from "./load.mjs";
import { model } from "./solver-values.mjs";
import { program } from "./upgrade-store.mjs";
import { joinedWitness } from "./guard-joins.mjs";

function invoke(command, args, input, timeout = 15000) {
  const r = spawnSync(command, args, { input, timeout, encoding: "utf8", maxBuffer: 16 << 20 });
  if (r.error) throw r.error;
  requireThat(r.status === 0 && !r.stderr.trim(), r.stderr.trim() || command + " failed");
  return r.stdout.trim();
}

// Reconstruct the exact set of retained guarded routes a second time
// from the generated protocols. Always include the request for a reply.
export function guardCoverage(pair, checks, {allRequests=false}={}) {
  const expected = new Set();
  if (allRequests) for (const {layout} of pair) for (const [operation,op] of Object.entries(layout.operations))
    if (["read","write"].includes(op.mode)) expected.add(operation);
  for (const { layout } of pair) for (const { operation, reply } of layout.rules ?? []) {
    if (!["read", "write"].includes(pair[0].layout.operations[operation]?.mode)) continue;
    expected.add(operation);
    if (reply !== undefined) expected.add(operation + "::" + reply);
  }
  const actual = checks.map(({ operation, reply, readonly, expiry, query }) => {
    const sources = new Set(pair.flatMap(p => p.layout.rules ?? [])
      .filter(r => r.operation === operation && r.from).map(r => r.from));
    if (query) requireThat(same(sources, new Set(query.queue ? [query.queue] : [])), "Unexpected queue source");
    for (const { layout } of pair) {
      const op = layout.operations[operation];
      if (query?.queue) requireThat(layout.operations[query.queue]?.mode === "local", "Missing retained local operation");
      requireThat(op.mode === (readonly ? "read" : "write") && expiry === Object.hasOwn(op.replies, "Expired") &&
        (reply === null || Object.hasOwn(op.replies, reply)), "Changed operation " + operation);
    }
    return reply === null ? operation : operation + "::" + reply;
  });
  requireThat(same([...expected].sort(), actual.sort()), "Incomplete guarded operation set");
}

class Disagreement extends Error {}

export function admission(check) {
  try { check(); }
  catch (e) {
    if (!(e instanceof ArithmeticError || e instanceof ContractError ||
        e instanceof ProtocolError || e instanceof RefinementError)) throw e;
    return { accepted: false, error: e.name, message: e.message };
  }
  return { accepted: true };
}

function replay({ machine: { protocol } }, check, { context, request, result, queue }, expected) {
  const cmd = { kind: check.operation, payload: request, readonly: check.readonly, timeoutMs: 1 };
  if (check.expiry) cmd.safeUntilMs = 1;
  protocol.context(context);
  const sent = admission(() => protocol.command(cmd, context, queue));
  if (result && !sent.accepted) throw new Disagreement("Request failed before the reply");
  const observed = result ? admission(() => protocol.exchange(cmd.kind, request, context, result, queue)) : sent;
  if (observed.accepted !== expected) throw new Disagreement("Solver and generated protocol disagree");
  return observed;
}

function wire(value) {
  if (!value || typeof value !== "object") return value;
  if (Object.hasOwn(value, "#isSome")) {
    requireThat(typeof value["#isSome"] === "boolean" && Object.hasOwn(value, "#Some") &&
      Object.keys(value).length === 2, "Incomplete optional exchange input");
    return value["#isSome"] ? { tag: "Some", value: wire(value["#Some"]) } : { tag: "None" };
  }
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, wire(v)]));
}

export function exchange(previous, reply, values, source) {
  const data = { context: {}, request: {} };
  if (reply !== null) data.reply = { tag: reply };
  if (source) data.queue = { operation: source };
  for (const [path, x] of Object.entries(values)) {
    const [root, ...fields] = path.split(".");
    requireThat(Object.hasOwn(data, root) && fields.length && fields.length <= 5 && fields.every(Boolean),
      "Unexpected guard input");
    let part = data[root];
    const field = fields.pop();
    for (const key of fields) {
      if (!Object.hasOwn(part, key)) Object.defineProperty(part, key, { value: {}, enumerable: true });
      part = part[key];
    }
    Object.defineProperty(part, field, { value: x, enumerable: true });
  }
  const { context, request, queue, reply: result } = wire(data);
  if (queue) {
    requireThat(previous.machine.local?.role === "writer" && previous.machine.local.operation === source,
      "Wrong Writer interface");
    previous.machine.protocol.arguments({ ...context, head: queue.head, tail: queue.tail });
  }
  return { context, request, ...(result && { result }), ...(queue && { queue }) };
}

const questions = {
  common: ["(and oldAccepts newAccepts)", true, true],
  lost: ["(and oldAccepts (not newAccepts))", true, false],
  added: ["(and (not oldAccepts) newAccepts)", false, true],
};

function confirm(pair, check, values, before, after) {
  const tuple = exchange(pair[0], check.reply, values, check.query.queue);
  try {
    return { ...tuple, before: replay(pair[0], check, tuple, before), after: replay(pair[1], check, tuple, after) };
  } catch (e) {
    if (!(e instanceof Disagreement) || !check.query.joins.length) throw e;
    // Free append results and length failures can be impossible in JS.
  }
}

// A second search can propose a different old tuple. Assert no loss
// until both generated validators have actually checked that proposal.
export function checkLossProposal(pair,{operation,reply,queue},values) {
  const tuple=exchange(pair[0],reply,values,queue);
  return checkLoss(pair,{operation,reply},tuple);
}

export function checkLoss(pair,{operation,reply},tuple) {
  requireThat((tuple.result?.tag ?? null) === reply, "Mismatched guard reply");
  const op=pair[0].layout.operations[operation];
  const check={operation,readonly:op.mode==="read",expiry:Object.hasOwn(op.replies,"Expired")};
  return {...tuple,before:replay(pair[0],check,tuple,true),after:replay(pair[1],check,tuple,false)};
}

function prove(check, pair, index, dir, solve) {
  const { operation, reply, query, reason } = check;
  const row = { operation, reply, status: "unverified" };
  try {
    requireThat(query, reason ?? "Missing exchange query");
    if (query.queue) row.queue = query.queue;
    if (query.joins.length) row.abstractJoins = query.joins.length;
    const ids = query.variables.map(({ id }) => id);
    requireThat(ids.every((id, i) => id === "x" + i), "Unexpected input symbols");
    const tests = Object.values(questions).map(([test]) => "(push 1)\n(assert " + test + ")\n(check-sat)\n(pop 1)\n");
    const script = query.smt + tests.join("");
    row.digest = hash(script);
    if (dir) {
      row.file = "exchange-" + (index + 1) + ".smt2";
      writeFileSync(join(dir, row.file), script, { flag: "wx" });
    }
    const answers = solve(script).split(/\r?\n/);
    requireThat(answers.length === tests.length && answers.every(a => a === "sat" || a === "unsat"),
      "Incomplete guard result");
    row.answers = Object.fromEntries(Object.keys(questions).map((name, i) => [name, answers[i]]));
    for (const [name, [test, before, after]] of Object.entries(questions)) {
      if (row.answers[name] === "unsat") continue;
      const input = ids.length ? "(get-value (" + ids.join(" ") + "))\n" : "";
      const found = solve(query.smt + "(assert " + test + ")\n(check-sat)\n" + input);
      requireThat(ids.length ? found.startsWith("sat\n") : found === "sat", "Inconsistent guard model");
      const values = ids.length ? model(query, found.slice(4)) : {};
      let witness = confirm(pair, check, values, before, after);
      if (!witness) {
        const proposal = joinedWitness(query, test, values, solve);
        if (proposal) witness = confirm(pair, check, proposal, before, after);
      }
      if (witness) row[name] = witness;
      else (row.unreplayed ??= []).push(name);
    }
    requireThat(!row.unreplayed || row.lost, "Could not replay all abstract join models");
    requireThat(row.common || row.lost, "No accepted baseline exchange in scope");
    row.status = row.lost ? "loss" : row.added ? "extended" : "equal";
  } catch (e) {
    if (e instanceof Disagreement) row.status = "disagreement";
    row.reason = e.message;
  }
  return row;
}

export async function guardEvidence(compiler, files, { out, digests } = {}) {
  const report = {
    status: "unverified", checks: [],
    scope: "Admission by enforce rules on retained remote requests and their replies. Reply comparisons require a request admitted by both builds.",
    limits: [
      "Assumes the checked scalar lowering and Z3. Arithmetic and validation failures deny admission.",
      "String concatenation may fail. Its abstract result can be spurious. Only concrete replays establish an admission difference.",
      "An admitted exchange need not be generated by a reachable state or returned by a real adapter.",
      "Writer comparisons with a queue assume one or two assigned subjects accepted by the previous Writer's input validator.",
      "No inference about local answers, emits, migrations, handler behavior, progress or whole-program equivalence.",
    ],
  };
  try {
    requireThat(files.length === 2, "Expected two Gamma sources");
    const plan = JSON.parse(invoke(compiler, ["__guard-plan", ...files]));
    const pair = await Promise.all(files.map(async file => program(compiler, file, await program(compiler, file))));
    report.digests = pair.map(p => p.info.digest);
    requireThat(same(report.digests, [hash(plan.before), hash(plan.after)]) && (!digests || same(report.digests, digests)) &&
      same(plan.versions, pair.map(p => p.machine.version)), "Build changed during guard comparison");
    guardCoverage(pair, plan.checks);
    requireThat(plan.checks.length, "No retained remote enforcement");
    const dir = out && join(out, "guards");
    if (dir) mkdirSync(dir);
    const deadline = performance.now() + 12000;
    const solve = script => {
      requireThat(performance.now() < deadline, "Guard solver budget exhausted");
      report.solver ??= invoke("z3", ["--version"], undefined, 3000);
      return invoke("z3", ["-in", "-smt2", "-T:2"], script, 3000);
    };
    report.checks = plan.checks.map((check, i) => prove(check, pair, i, dir, solve));
    const has = status => report.checks.some(r => r.status === status);
    if (has("disagreement")) report.status = "disagreement";
    else if (has("loss")) report.status = "loss";
    else if (!has("unverified")) report.status = has("extended") ? "extended" : "equal";
  } catch (e) { report.error = e.message; }
  return report;
}

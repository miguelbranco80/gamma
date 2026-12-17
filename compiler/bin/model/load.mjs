// Use the same compiler, generated decisions, validators and view functions
// as gamma run. Only finite data and public expectations come from the owner.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";

export const same = isDeepStrictEqual;
export const hash = data => createHash("sha256").update(data).digest("hex");
export const read = file => readFileSync(file, "utf8");
export const json = file => JSON.parse(read(file));
export const tag = key => key.split("/")[0];
// The model retains Gamma record keys. Generated TypeScript uses camel case.
export const wireKey = name => name.replace(/_+([^_]?)/g, (_, c) => c.toUpperCase());
// A durable route is Service.method or Service.method.lane. The lane
// selects a handler inside Gamma. Both lanes reach the same recipient.
export const methodOf = route => route.split(".").slice(0, 2).join(".");
export const option = value => value === undefined ? { tag: "None" } : { tag: "Some", value };

// A task's return value remains public alongside its views. A raw
// machine exposes the terminal state only when no views are compared.
export function publicResult(machine, state, views) {
  if (machine.terminalTags.has(state.tag) &&
      (machine.source?.task === true || Object.keys(views).length === 0)) return state;
}

export function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

export function fields(object, required, optional = []) {
  requireThat(object && typeof object === "object" && !Array.isArray(object), "Expected a record");
  const keys = Object.keys(object);
  for (const name of required) requireThat(keys.includes(name), "Missing " + name);
  for (const name of keys) requireThat(required.includes(name) || optional.includes(name), "Unexpected field " + name);
}

export function keys(object, expected, label) {
  const actual = Object.keys(object).sort();
  const wanted = [...expected].sort();
  requireThat(same(actual, wanted), label + " needs " + wanted.join(", ") + ". Got " + actual.join(", "));
}

// The only interpolation is a whole value. JSON data never runs as code.
export function expand(template, bindings) {
  if (Array.isArray(template)) return template.map(value => expand(value, bindings));
  if (template && typeof template === "object") {
    return Object.fromEntries(Object.entries(template).map(([k, value]) => [k, expand(value, bindings)]));
  }
  if (typeof template !== "string" || !template.startsWith("$")) return template;
  if (template.startsWith("$$")) return template.slice(1);
  let value = bindings;
  for (const part of template.slice(1).split(".")) {
    requireThat(value && typeof value === "object" && Object.hasOwn(value, part), "Unknown example value " + template);
    value = value[part];
  }
  return value;
}

export async function compile(compiler, entry, runtime = new URL("../../../runtime/src/index.ts", import.meta.url).href,
    { observeReleases = false } = {}) {
  const scratch = mkdtempSync(join(tmpdir(), "gamma-model-"));
  try {
    const output = join(scratch, "entry.ts");
    const observed = join(scratch, "observed.ts");
    const args = observeReleases ? ["__release-probe", entry, output, observed, runtime]
      : ["build", entry, output, "--runtime-import", runtime];
    const result = spawnSync(compiler, args, { encoding: "utf8", timeout: 20000 });
    if (result.error) throw result.error;
    requireThat(result.status === 0, result.stderr.trim() || "Build failed");
    const bindings = await import(pathToFileURL(output).href);
    const digest = hash(read(output).replace(JSON.stringify(runtime), '"@gamma/runtime"'));
    return { bindings, digest, ...(observeReleases && { observed: await import(pathToFileURL(observed).href) }) };
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

export function coverage(machine, commands) {
  requireThat(![...machine.inputs.replies].some(event => event.split(".").length > 2),
    "This single-request example model cannot combine named lanes on one adapter");
  const replies = new Set();
  for (const [name, command] of Object.entries(commands)) {
    fields(command, ["read", "replies"], ["request", "requests"]);
    requireThat(typeof command.read === "boolean" && ("request" in command) !== ("requests" in command),
      "Supply read mode and exactly one request or requests field for " + name);
    const variants = Object.keys(command.replies);
    requireThat(variants.length > 0, "No replies for " + name);
    for (const variant of variants) {
      requireThat(/^[A-Za-z_]\w*(\/[A-Za-z_]\w*)?$/.test(variant), "Invalid answer " + variant);
      replies.add(name + "::" + tag(variant));
    }
  }
  requireThat(same(replies, machine.inputs.replies), "Incomplete remote answer coverage for " + machine.name +
    ". Expected " + [...machine.inputs.replies].join(", ") + ". Got " + [...replies].join(", "));
  for (const state of Object.values(machine.source.states)) {
    requireThat(!state.timer && !state.defer.length, "Timers and deferred events need a larger model");
  }
}

export function samples(service, file) {
  const { machine, key } = service;
  const policy = json(file);
  fields(policy, ["schema", "examples", "views", "after", "cancelWhile"]);
  requireThat(policy.schema === 1, "Unsupported contract schema");
  const dataFile = resolve(dirname(file), policy.examples);
  const data = json(dataFile);
  fields(data, ["clients", "values", "commands"], machine.local ? ["subject", "local"] : []);
  coverage(machine, data.commands);
  requireThat(Array.isArray(data.clients) && data.clients.length > 0, "Need a client example");
  requireThat(Array.isArray(policy.cancelWhile), "Supply the operations that allow cancellation");
  for (const name of policy.cancelWhile) requireThat(Object.hasOwn(data.commands, name) || name === machine.local?.operation,
    "Unknown cancellation window " + name);
  const events = ["Submit", ...machine.inputs.events];
  for (const [op, c] of Object.entries(data.commands)) {
    for (const reply of Object.keys(c.replies)) events.push(op + "::" + reply);
  }
  if (machine.local) {
    requireThat(data.subject !== undefined && Object.keys(data.local ?? {}).length, "Need local request and answer samples");
    for (const event of Object.keys(data.local)) {
      requireThat(tag(event) === machine.local.reply && /^(\w+)\.(\w+)::\w+(\/\w+)?$/.test(event),
        "Invalid local reply " + event);
      events.push(event);
    }
  }
  keys(policy.after, events, "Public observations");
  const viewNames = Object.keys(policy.views);
  for (const name of viewNames) {
    requireThat(/^[A-Za-z_]\w*$/.test(name), "Invalid observation name " + name);
    keys(policy.views[name], Object.keys(service.views), "Public views for " + name);
  }
  for (const [input, pair] of Object.entries(policy.after)) {
    requireThat(Array.isArray(pair) && pair.length === 2 && viewNames.includes(pair[0]) &&
      (pair[1] === "Done" || Object.hasOwn(data.commands, pair[1]) || pair[1] === machine.local?.operation),
      "Expected a declared view and operation after " + input);
  }

  const unique = new Set();
  const clients = data.clients.map(client => {
    fields(client, ["scope", "id", "args", "values"]);
    const { scope, id, args } = client;
    const operation = JSON.stringify([scope, id]);
    requireThat([scope, id].every(s => typeof s === "string" && s.length > 0) && !unique.has(operation),
      "Each example needs a distinct scoped request");
    unique.add(operation);
    keys(args, Object.keys(service.inputs), "Task arguments");
    const inputs = { ...args, [key]: operation };
    machine.protocol.arguments(inputs);
    const env = { operation, args, none: option() };
    for (const definitions of [client.values, data.values]) {
      for (const [k, value] of Object.entries(definitions)) {
        requireThat(!Object.hasOwn(env, k) && /^[A-Za-z_]\w*$/.test(k) && k !== "__proto__", "Duplicate or invalid binding " + k);
        env[k] = expand(value, env);
      }
    }
    const subject = expand(data.subject, env);
    const local = expand(data.local ?? {}, env);
    const views = expand(policy.views, env);
    for (const [name, entries] of [["views", views], ["local answers", local]]) {
      const pairs = Object.entries(entries);
      for (let i = 0; i < pairs.length; i++) for (const alt of pairs.slice(0, i)) {
        requireThat(!same(pairs[i][1], alt[1]), "Indistinguishable " + name + " " + pairs[i][0] + " and " + alt[0]);
      }
    }
    return { inputs, env, subject, local, views, commands: expand(data.commands, env) };
  });
  return { policy, clients, service, inputs: { contract: hash(read(file)), examples: hash(read(dataFile)) } };
}

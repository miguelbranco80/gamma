// One owner's promise, shared by the model checker, provider checks and
// the after-the-fact audit. All substitutions copy a whole JSON value.
import { isDeepStrictEqual as same } from "node:util";
import { checkedSend, EvidenceError } from "./checked-send.ts";
import type { SendContext, SendReply } from "./types.ts";

type Dict = Record<string, unknown>;
type Answer = { tag: string; value?: unknown };
type Write = { op: string; request: Dict; ok: Answer };
type Lookup = { op: string; request: Dict; found: Answer; missing?: Answer };
export type OutcomeOrder = { operation: string; args: Dict; values?: Dict };
export type OutcomeStatement = {
  complete: boolean;
  entries: { operation: string | null; body: Dict; receipt: string }[];
};
export type OutcomeHistory = {
  orders: OutcomeOrder[];
  statement: OutcomeStatement;
  results: { operation: string; value: unknown }[];
};
type Example = { args: Dict; receipt: string; values?: Dict };
type Problem = { reason: string; operation?: string; expected?: unknown; actual?: unknown };
type Contract = {
  schema: 1; name: string; recipient: "append" | "idempotent"; view?: string;
  examples: Example[]; before?: Dict[]; write: Write; lookup: Lookup;
  concat?: Record<string, string[]>;
  confirmed: unknown; unresolved: unknown[];
};

function need(test: unknown, why: string): asserts test {
  if (!test) throw new TypeError(why);
}
function name(value: unknown): asserts value is string {
  need(typeof value === "string" && value.length > 0, "Expected a nonempty identifier");
}
function record(value: unknown, required?: string[], optional: string[] = []): asserts value is Dict {
  need(value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype, "Expected a JSON object");
  if (!required) return;
  for (const key of required) need(Object.hasOwn(value, key), "Missing " + key);
  for (const key of Object.keys(value)) need(required.includes(key) || optional.includes(key), "Unknown field " + key);
}
function data(value: unknown) {
  if (Array.isArray(value)) { for (const item of value) data(item); return; }
  if (value && typeof value === "object") {
    record(value);
    for (const item of Object.values(value)) data(item);
    return;
  }
  need(value === null || typeof value === "boolean" || typeof value === "string" ||
    Number.isSafeInteger(value), "Expected JSON data with safe integers");
}

function expand(value: unknown, vars: Dict): unknown {
  if (Array.isArray(value)) return value.map(v => expand(v, vars));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expand(v, vars)]));
  if (typeof value !== "string" || !value.startsWith("$")) return value;
  if (value.startsWith("$$")) return value.slice(1);
  let result: unknown = vars;
  for (const field of value.slice(1).split(".")) {
    need(result && typeof result === "object" && Object.hasOwn(result, field), "Unknown reference " + value);
    result = (result as Dict)[field];
  }
  return structuredClone(result);
}

function reply(value: unknown): asserts value is Answer {
  record(value, ["tag"], ["value"]);
  need(typeof value.tag === "string" && /^[A-Za-z_]\w*$/.test(value.tag) &&
    !["UncertainCrash", "TimedOut", "Expired"].includes(value.tag), "Expected a concrete reply tag");
}
function operation(op: unknown) {
  need(typeof op === "string" && /^[A-Za-z_]\w*\.[A-Za-z_]\w*$/.test(op), "Expected an External.operation name");
}
function validate(spec: unknown): asserts spec is Contract {
  data(spec);
  record(spec, ["schema", "name", "recipient", "examples", "write", "lookup", "confirmed", "unresolved"], ["before", "view", "concat"]);
  need(spec.schema === 1 && typeof spec.name === "string" && /^[A-Za-z_]\w*$/.test(spec.name), "Expected schema 1 and an outcome name");
  need(spec.recipient === "append" || spec.recipient === "idempotent", "Choose append or idempotent recipient");
  if (spec.view !== undefined) name(spec.view);
  need(Array.isArray(spec.examples) && spec.examples.length, "An outcome needs concrete examples");
  need(Array.isArray(spec.unresolved), "Expected a list of unresolved results");
  record(spec.write, ["op", "request", "ok"]);
  record(spec.lookup, ["op", "request", "found"], ["missing"]);
  operation(spec.write.op);
  operation(spec.lookup.op);
  need(spec.write.op !== spec.lookup.op, "The write and lookup must be distinct");
  reply(spec.write.ok);
  reply(spec.lookup.found);
  if (spec.lookup.missing !== undefined) {
    reply(spec.lookup.missing);
    need(spec.lookup.missing.tag !== spec.lookup.found.tag, "Ambiguous lookup result");
  }
  if (spec.before !== undefined) {
    need(Array.isArray(spec.before), "Expected a list of setup steps");
    const delays = new Map<string, number>();
    for (const step of spec.before) {
      record(step);
      if (Object.hasOwn(step, "op")) {
        record(step, ["op", "request", "reply"]);
        operation(step.op);
        need(step.op !== spec.write.op && step.op !== spec.lookup.op, "Cannot hide a checked operation in setup");
        reply(step.reply);
      } else if (Object.hasOwn(step, "event")) {
        record(step, ["event"], ["payload"]);
        name(step.event);
      } else {
        record(step, ["timer"], ["afterMs"]);
        name(step.timer);
        if (step.afterMs !== undefined) {
          need(typeof step.afterMs === "number" && step.afterMs >= 0, "Expected a nonnegative afterMs");
          need(!step.timer.startsWith("$"), "Expected a literal timer name with afterMs");
          need(!delays.has(step.timer) || delays.get(step.timer) === step.afterMs,
            "Conflicting delays for " + step.timer);
          delays.set(step.timer, step.afterMs);
        }
      }
    }
  }
  if (spec.concat !== undefined) {
    record(spec.concat);
    record(spec.write.request);
    record(spec.lookup.request);
    const used = [...Object.values(spec.write.request), ...Object.values(spec.lookup.request)];
    need(Object.keys(spec.concat).length, "Expected a named concatenation");
    for (const [key, parts] of Object.entries(spec.concat)) {
      need(/^[A-Za-z_]\w*$/.test(key) && used.includes("$values." + key),
        "A concatenation must name a top-level write or lookup value");
      need(Array.isArray(parts) && parts.length, "Expected a nonempty list of string parts");
      for (const part of parts) {
        need(typeof part === "string", "Expected a literal or reference in concat." + key);
        if (!part.startsWith("$") || part.startsWith("$$")) continue;
        need(/^\$(args|values)(\.[A-Za-z_]\w*)+$/.test(part), "Invalid string reference " + part);
        const [namespace, field] = part.split(".");
        need(namespace !== "$values" || !Object.hasOwn(spec.concat, field!),
          "A concatenation cannot depend on another computed value");
      }
    }
  }
  for (const example of spec.examples) {
    record(example, ["args", "receipt"], ["values"]);
    name(example.receipt);
    record(example.args);
    if (example.values !== undefined) record(example.values);
  }
}

// An expected string is still supplied independently by the owner.
// Never replace an inconsistent approval with a freshly calculated one.
function inconsistent(spec: Contract, order: Pick<OutcomeOrder, "args" | "values">): Problem | undefined {
  const values = order.values ?? {};
  for (const [key, parts] of Object.entries(spec.concat ?? {})) {
    const expected = parts.map(part => {
      const value = expand(part, { args: order.args, values });
      need(typeof value === "string", "Expected a string for " + part);
      return value;
    }).join("");
    need(Object.hasOwn(values, key), "Missing approved value " + key);
    if (values[key] !== expected) {
      return { reason: "inconsistent-authorization", expected: { [key]: expected }, actual: { [key]: values[key] } };
    }
  }
  return undefined;
}

function instantiate(spec: Contract, input: Example) {
  const vars = { args: input.args, values: input.values ?? {} };
  const answer = { ...vars, receipt: input.receipt };
  const write = { op: spec.write.op, request: expand(spec.write.request, vars), ok: expand(spec.write.ok, answer) };
  const lookup = { op: spec.lookup.op, request: expand(spec.lookup.request, vars),
    found: expand(spec.lookup.found, answer), missing: expand(spec.lookup.missing, vars) };
  record(write.request);
  record(lookup.request);
  const confirmed = expand(spec.confirmed, answer);
  const unresolved = spec.unresolved.map(v => expand(v, vars));
  need(!unresolved.some(result => same(result, confirmed)), "A confirmed result cannot also be unresolved");
  return { ...input, before: expand(spec.before ?? [], vars), write, lookup, confirmed, unresolved };
}

function order(value: unknown): asserts value is OutcomeOrder {
  record(value, ["operation", "args"], ["values"]);
  name(value.operation);
  record(value.args);
  if (value.values !== undefined) record(value.values);
}

function statement(value: unknown): asserts value is OutcomeStatement {
  record(value, ["complete", "entries"]);
  need(typeof value.complete === "boolean" && Array.isArray(value.entries), "Expected a statement with a completeness flag and rows");
  for (const entry of value.entries) {
    record(entry, ["operation", "body", "receipt"]);
    if (entry.operation !== null) name(entry.operation);
    name(entry.receipt);
    record(entry.body);
  }
}

function history(value: unknown): asserts value is OutcomeHistory {
  data(value);
  record(value, ["orders", "statement", "results"]);
  need(Array.isArray(value.orders) && value.orders.length && Array.isArray(value.results), "Expected orders and results");
  for (const item of value.orders) order(item);
  statement(value.statement);
  for (const result of value.results) {
    record(result, ["operation", "value"]);
    name(result.operation);
  }
}

// A partial statement can leave the receipt unknown. Bind its first
// occurrence from the caller and check the entire result against that
// candidate. Never treat a caller's report as evidence of a commit.
function reportedReceipt(pattern: unknown, value: unknown): string | null | undefined {
  if (pattern === "$receipt") return typeof value === "string" && value.length ? value : null;
  if (pattern && typeof pattern === "object") {
    for (const [key, child] of Object.entries(pattern)) {
      const item = value && typeof value === "object" && Object.hasOwn(value, key) ? (value as Dict)[key] : undefined;
      const found = reportedReceipt(child, item);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

function examine(spec: Contract, evidence: unknown) {
  history(evidence);
  const orders = new Map<string, OutcomeOrder>();
  const problems: Problem[] = [], gaps: Problem[] = [];
  for (const item of evidence.orders) {
    need(!orders.has(item.operation), "Duplicate authorization " + item.operation);
    const conflict = inconsistent(spec, item);
    if (conflict) problems.push({ ...conflict, operation: item.operation });
    orders.set(item.operation, item);
  }
  const rows = new Map<string, OutcomeStatement["entries"][number]>();
  const receipts = new Map<string, Dict>(), observed = new Set<string>();
  const receiptOwners = new Map<string, string>(), confirmations = new Map<string, unknown>();
  let complete = evidence.statement.complete;
  if (!complete) gaps.push({ reason: "partial-statement" });
  for (const entry of evidence.statement.entries) {
    const { operation, body, receipt } = entry;
    if (receipts.has(receipt)) problems.push({ reason: "reused-receipt", actual: receipt });
    receipts.set(receipt, body);
    if (operation === null) { gaps.push({ reason: "unattributed-commit", actual: receipt }); complete = false; continue; }
    receiptOwners.set(receipt, operation);
    const item = orders.get(operation);
    if (!item) { problems.push({ reason: "unauthorized-commit", operation }); continue; }
    const expected = instantiate(spec, { ...item, receipt }).write.request;
    if (!same(expected, body)) problems.push({ reason: "wrong-request", operation, expected, actual: body });
    if (rows.has(operation)) problems.push({ reason: "duplicate-commit", operation });
    rows.set(operation, entry);
  }
  for (const { operation, value } of evidence.results) {
    const item = orders.get(operation);
    need(item, "Unknown result " + operation);
    observed.add(operation);
    const row = rows.get(operation);
    const context = { args: item.args, values: item.values ?? {} };
    if (spec.unresolved.some(result => same(expand(result, context), value))) {
      gaps.push({ reason: "unresolved", operation });
      continue;
    }
    if (confirmations.has(operation) && !same(confirmations.get(operation), value)) {
      problems.push({ reason: "conflicting-results", operation, actual: value });
    }
    confirmations.set(operation, value);
    if (row) {
      const expected = instantiate(spec, { ...item, receipt: row.receipt }).confirmed;
      if (!same(expected, value)) problems.push({ reason: "wrong-result", operation, expected, actual: value });
    } else if (complete) {
      problems.push({ reason: "missing-commit", operation });
    } else {
      const receipt = reportedReceipt(spec.confirmed, value);
      if (receipt === null || !same(value, expand(spec.confirmed, { ...context, receipt }))) {
        problems.push({ reason: "wrong-result", operation, actual: value });
      } else if (receipt !== undefined) {
        const owner = receiptOwners.get(receipt);
        if (owner && owner !== operation) problems.push({ reason: "reused-receipt", operation, actual: receipt });
        const visible = receipts.get(receipt);
        if (visible) {
          const expected = instantiate(spec, { ...item, receipt }).write.request;
          if (!same(visible, expected)) problems.push({ reason: "wrong-request", operation, expected, actual: visible });
        }
        receiptOwners.set(receipt, operation);
      }
    }
  }
  for (const operation of orders.keys()) if (!observed.has(operation)) gaps.push({ reason: "missing-result", operation });
  const status = problems.length ? "violated" : gaps.length ? "inconclusive" : "matched";
  return { status, problems, gaps } as const;
}

type Provider = Record<string, Record<string, (args: unknown, ctx: SendContext) => Promise<SendReply>>>;
export type OutcomeSource = {
  order(instanceId: string): OutcomeOrder;
  statement(operation: string): OutcomeStatement;
};

/** Bind both routes to success to the same independently supplied evidence.
 * The provider returns a complete statement scoped to ONE operation. */
function protect<T extends object>(spec: Contract, externals: T, source: OutcomeSource): T {
  const providers = externals as Provider;
  const wrapped: Provider = { ...providers };
  const pending = new Set<string>();
  const bound = new Set<string>();
  function rows(operation: string) {
    const records = source.statement(operation);
    data(records);
    statement(records);
    return records;
  }
  for (const field of ["write", "lookup"] as const) {
    const [service, operation] = spec[field].op.split(".") as [string, string];
    // Match the generated TypeScript adapter method, including snake_case.
    const method = operation.replace(/_+([A-Za-z0-9])?/g, (_, c) => c?.toUpperCase() ?? "")
      .replace(/^[A-Z]/, c => c.toLowerCase());
    const route = service + "." + method;
    need(!bound.has(route), "Ambiguous adapter method " + route);
    bound.add(route);
    const host = providers[service];
    const send = host?.[method];
    need(host && Object.hasOwn(host, method) && typeof send === "function", "Missing adapter " + spec[field].op);
    async function run(args: unknown, ctx: SendContext) {
      const item = structuredClone(source.order(ctx.instanceId));
      data(item);
      order(item);
      if (inconsistent(spec, item)) throw new EvidenceError("request");
      const vars = { args: item.args, values: item.values ?? {} };
      let existing: string | undefined;
      const attempt = checkedSend(send!.bind(host), {
        authorize(request) {
          if (!same(request, expand(spec[field].request, vars))) return false;
          if (field === "lookup") return true;
          const records = rows(item.operation);
          if (!records.complete) return false;
          if (!records.entries.length) return true;
          const [row] = records.entries;
          existing = row?.receipt;
          return spec.recipient === "idempotent" && records.entries.length === 1 &&
            row?.operation === item.operation && same(row.body, request);
        },
        verify(_, result, { instanceId }) {
          if (result.tag === "TimedOut" || result.tag === "UncertainCrash") return true;
          if (!same(item, source.order(instanceId))) return false;
          const records = rows(item.operation);
          if (!records.complete) return false;
          if (!records.entries.length) return field === "lookup" && !!spec.lookup.missing &&
            same(result, expand(spec.lookup.missing, vars));
          const [row] = records.entries;
          if (!row || records.entries.length !== 1 || row.operation !== item.operation) return false;
          if (existing !== undefined && existing !== row.receipt) return false;
          const expected = instantiate(spec, { ...item, receipt: row.receipt });
          return same(row.body, expected.write.request) &&
            same(result, field === "write" ? expected.write.ok : expected.lookup.found);
        },
      });
      if (field === "lookup") return attempt(args, ctx);
      // Serial within this wrapper only. Other workers and delayed
      // requests still need a unique constraint at the recipient.
      if (pending.has(item.operation)) throw new EvidenceError("request");
      pending.add(item.operation);
      try { return await attempt(args, ctx); }
      finally { pending.delete(item.operation); }
    }
    wrapped[service] = { ...wrapped[service], [method]: run };
  }
  return wrapped as T;
}

export function defineOutcome(contract: unknown) {
  validate(contract);
  const spec = structuredClone(contract);
  const examples = spec.examples.map((input, i) => {
    const conflict = inconsistent(spec, input);
    need(!conflict, "Inconsistent authorization in example " + (i + 1) + ". Expected " + JSON.stringify(conflict?.expected));
    return instantiate(spec, input);
  });
  return {
    name: "Outcome_" + spec.name, recipient: spec.recipient, view: spec.view, examples,
    audit: (evidence: unknown) => examine(spec, evidence),
    guard: <T extends object>(externals: T, source: OutcomeSource) => protect(spec, externals, source),
  };
}

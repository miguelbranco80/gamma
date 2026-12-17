// Test one promised field copy per observed write. The test owns the
// instance -> operation binding before delivery. A read-only query must
// expose each committed effect once, with its operation and unique receipt.
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual as same } from "node:util";

const key = x => typeof x === "string" && x.length > 0;
const scalar = x => typeof x === "string" || Number.isSafeInteger(x);
const positive = x => Number.isSafeInteger(x) && x > 0;

export function snapshot(path, sql) {
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    return db.prepare(sql).all();
  } catch (e) {
    if (e.code !== "ERR_SQLITE_ERROR" && e.code !== "ERR_OUT_OF_RANGE") throw e;
    return null;
  } finally { db?.close(); }
}

// Match the dispatch identity and payload even if no reply returned.
// Multiple attempts are comparable only if they sent the same request.
export function sent(h, method) {
  if (!Array.isArray(h?.outbox) || !Array.isArray(h.calls) ||
      !Array.from(h.outbox).every(r => key(r?.kind)) ||
      !Array.from(h.calls).every(c => key(c?.claim?.kind))) return;
  if (new Set(h.outbox.map(r => r.attempt_id)).size !== h.outbox.length) return;
  const requests = h.outbox.filter(r => r.kind === method);
  const calls = h.calls.filter(c => c.claim.kind === method);
  const byId = new Map(requests.map(r => [r.attempt_id, r]));
  if (requests.length !== calls.length) return;
  let payload;
  for (const { claim } of calls) {
    const row = byId.get(claim.attemptId);
    if (!row || !positive(claim.attemptId) || !positive(claim.claimGen) ||
        row.claim_gen !== claim.claimGen || claim.instanceId !== h.instance ||
        (Object.hasOwn(row, "instance_id") && row.instance_id !== h.instance) ||
        row.readonly !== 0 || claim.readonly !== false) return;
    byId.delete(claim.attemptId);
    let body;
    try { body = JSON.parse(row.payload_json); } catch { return; }
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        !same(body, claim.payload) || (payload && !same(body, payload))) return;
    payload = body;
  }
  if (payload) return { payload, sends: calls.length };
}

export async function observeCopies({ path, sql, owners, method, field, column }, run) {
  if (!(owners instanceof Map) || !owners.size) throw new TypeError("Expected an instance to operation map");
  const bindings = [...owners];
  const before = snapshot(path, sql);
  const histories = await run();
  const after = snapshot(path, sql);
  const bound = Map.groupBy(bindings, ([, op]) => op);
  const evidence = Map.groupBy(Array.isArray(histories) ? histories : [], h => h?.instance);
  const previous = new Set(before?.map(r => r.operation));
  const commits = Map.groupBy(after ?? [], r => r.operation);
  const all = [...(before ?? []), ...(after ?? [])];
  const unavailable = !before || !after || all.some(r => !key(r.operation) || !key(r.receipt));
  const receipts = Map.groupBy(all, r => r.receipt);
  const visible = Map.groupBy(after ?? [], r => r.receipt);
  // An old effect disappearing or changing under the query breaks the
  // append-only premise for this snapshot. Matching new rows cannot fix it.
  const rewritten = before?.some(r => !visible.get(r.receipt)?.some(row => same(r, row)));
  function compare(instance, operation) {
    const gap = reason => ({ status: "inconclusive", reason });
    if (!key(instance) || !key(operation) || bound.get(operation).length !== 1)
      return gap("ambiguous ownership");
    const matches = evidence.get(instance);
    const delivery = matches?.length === 1 && sent(matches[0], method);
    if (!delivery) return gap("missing or inconsistent delivery evidence");
    if (unavailable) return gap("missing recipient evidence");
    if (rewritten) return gap("recipient history changed");
    if (previous.has(operation)) return gap("operation already present");
    const rows = commits.get(operation);
    if (!rows) return gap("no visible commit");
    if (rows.some(r => receipts.get(r.receipt).length !== 1)) return gap("ambiguous receipt");
    const { payload, sends } = delivery;
    if (!key(field) || !key(column) || !Object.hasOwn(payload, field) || !scalar(payload[field]) ||
        rows.some(r => !Object.hasOwn(r, column) || !scalar(r[column]))) return gap("missing field");
    const differences = rows.filter(r => r[column] !== payload[field]).length;
    return { sends, rows: rows.length, differences,
      status: rows.length > 1 ? "multiple" : differences ? "different" : "equal" };
  }
  return new Map(bindings.map(([id, op]) => [id, compare(id, op)]));
}

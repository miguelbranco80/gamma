// A narrow experiment for one fresh, isolated test recipient. Every read
// gets a new SQLite snapshot. No reads through the adapter's connection.
import { DatabaseSync } from "node:sqlite"
import { isDeepStrictEqual } from "node:util"

function messages(path) {
  let db
  try {
    db = new DatabaseSync(path, { readOnly: true })
    return db.prepare("SELECT * FROM messages ORDER BY rowid").all()
  } catch (e) {
    if (e.code !== "ERR_SQLITE_ERROR") throw e
    return null
  } finally {
    db?.close()
  }
}

// Keep the observations with the run. Never take an arbitrary cached row
// or a connection that could already have an open read transaction.
export async function observePhone(path, run) {
  const before = messages(path)
  const history = structuredClone(await run())
  const after = messages(path)
  return {
    ...structuredClone({ history, after }),
    compare: fields => compare(history, before, after, fields)
  }
}

// A pair of field names is an explicit promise of exact copying, only
// when a commit is observed. No tag implies that there must be a commit.
function compare(history, before, after, fields) {
  const operation = "Phone.text"
  const complete = (xs, key) => Array.isArray(xs) && Array.from(xs).every(row =>
    typeof key(row) === "string" && key(row).length > 0)
  if (!complete(history?.outbox, r => r?.kind) || !complete(history.calls, c => c?.claim?.kind) ||
      typeof history.instance !== "string" || !history.instance.length)
    return { status: "inconclusive", reason: "missing delivery evidence" }
  const requests = history.outbox.filter(r => r.kind === operation)
  const calls = history.calls.filter(c => c.claim.kind === operation)
  const counts = { requests: requests.length, sends: calls.length, rows: after?.length ?? null }
  const gap = reason => ({ ...counts, status: "inconclusive", reason })
  if (!before || !after) return gap("missing observation")
  if (before.length) return gap("recipient already populated")
  if (requests.length !== 1 || calls.length !== 1) return gap("need one request and one call")
  const [request] = requests, [{ claim }] = calls
  let body
  try { body = JSON.parse(request.payload_json) }
  catch { return gap("invalid outbox") }
  const positive = n => Number.isSafeInteger(n) && n > 0
  if (!body || typeof body !== "object" || Array.isArray(body) || request.readonly !== 0 ||
      !positive(request.claim_gen) || !positive(request.attempt_id) ||
      (Object.hasOwn(request, "instance_id") && request.instance_id !== history.instance) ||
      claim.instanceId !== history.instance || claim.attemptId !== request.attempt_id ||
      claim.claimGen !== request.claim_gen || !isDeepStrictEqual(body, claim.payload))
    return gap("outbox and claim disagree")
  if (!after.length) return gap("no visible commit")
  if (after.length !== 1) return gap("multiple commits")
  const [row] = after
  const pairs = fields && typeof fields === "object" && !Array.isArray(fields) ? Object.entries(fields) : []
  const scalar = x => typeof x === "string" || Number.isSafeInteger(x)
  if (!pairs.length || pairs.some(([key, column]) => typeof column !== "string" ||
    !Object.hasOwn(body, key) || !Object.hasOwn(row, column) ||
    !scalar(row[column]) || !scalar(body[key])))
    return gap("missing field")
  const different = pairs.filter(([key, column]) => body[key] !== row[column]).map(([key]) => key)
  return { ...counts, status: different.length ? "different" : "equal", different }
}

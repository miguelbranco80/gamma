import { requireThat } from "./load.mjs";

function quote(s) {
  requireThat(typeof s === "string" && /^[\x20-\x7e]+$/.test(s || "-"), "Expected printable model labels");
  return JSON.stringify(s);
}
const set = list => "{" + list.join(", ") + "}";
const seq = list => "<<" + list.join(", ") + ">>";
const table = rows => "<<\n    " + rows.join(",\n    ") + "\n  >>";
const row = r => "Row(" + [quote(r.event), r.to, quote(r.answer ?? ""), quote(r.at)].join(",") + ")";

function samples(callers, worker, port) {
  const frames = callers.map(c => table(c.nodes.map(n =>
    "ClientInfo(" + quote(n.view) + "," + quote(n.effect) + "," + (n.terminal ? "TRUE" : "FALSE") + ")")));
  const replies = callers.map(c => table(c.rows.map(rows => set(rows.map(row)))));
  const workerFrames = table(worker.nodes.map(n => "WorkerInfo(" + seq(n.ids) + "," + quote(n.effect) + "," + n.seq + ")"));
  const workerReplies = table(worker.rows.map(rows => set(rows.map(row))));
  const starts = worker.starts.map(s => "ids = " + seq(s.ids) + " /\\ k = " + s.seq + " -> " + set([row(s)]));
  return [
    "Port == " + quote(port),
    "ClientNode(i,n) == " + table(frames) + "[i][n+1]",
    "ClientRows(i,n) == " + table(replies) + "[i][n+1]",
    "WorkerNode(n) == " + workerFrames + "[n+1]",
    "WorkerRows(n) == " + workerReplies + "[n+1]",
    "Starts(ids,k) == CASE " + starts.join("\n    [] ") + "\n    [] OTHER -> {}",
  ].join("\n\n");
}

export function render(template, model, tables, config, recipient, policy, independent) {
  const events = new Set([...tables.worker.events, ...tables.callers.flatMap(c => c.rows.flat().map(r => r.event))]);
  for (const group of config.progress) {
    requireThat(Array.isArray(group) && group.length && group.every(e =>
      events.has(e) && !Object.hasOwn(model.clients[0].local, e) && e !== "Submit" && e !== "Cancel"),
    "Progress requires external answers only");
    requireThat(new Set(group.map(e => e.split("::")[0])).size === 1, "One progress group must cover one operation");
  }
  const progress = config.progress.map(group => "    /\\ \\A k \\in Stores : SF_vars(Step(k," + set(group.map(quote)) + "))").join("\n");
  const labels = ["Ownership", "Enabled", ...config.invariants];
  requireThat(config.invariants.length && new Set(labels).size === labels.length &&
    labels.every(name => typeof name === "string" && /^[A-Za-z][A-Za-z0-9_]*$/.test(name)), "Need distinct named invariants");
  const coordination = independent ? ["Overlap", ...(config.independentWitnesses ?? [])] : ["Batch12", "Batch21", "SeparateBatches"];
  const witnesses = [...coordination, ...config.witnesses];
  requireThat(config.witnesses.length && new Set(witnesses).size === witnesses.length &&
    witnesses.every(name => typeof name === "string" && name !== "Pair" && /^[A-Za-z][A-Za-z0-9_]*$/.test(name)),
    "Need distinct named reachability witnesses");
  const replacements = {
    INDEPENDENT: independent ? "TRUE" : "FALSE",
    SAMPLES: samples(tables.callers, tables.worker, model.service.machine.local.operation),
    PROGRESS: progress || "    TRUE",
    RECIPIENT: recipient.trim(), POLICY: policy.trim(),
    WITNESSES: witnesses.map(name => "Never_" + name + " == ~(" + name + ")").join("\n"),
  };
  const tla = template.replace(/@([A-Z]+)@/g, (_, key) => replacements[key]);
  const cfg = ["SPECIFICATION Spec", ...labels.map(name => "INVARIANT " + name), "PROPERTY Completes", ""].join("\n");
  return { tla, cfg, witnesses, properties: [...labels, "Completes"] };
}

import { wireKey } from "./load.mjs";

function show(side, name) {
  const value = name.split(".").reduce((v,k) => v?.[wireKey(k)],side.write.payload);
  const text = JSON.stringify(value) ?? "absent";
  return text.length > 36 ? text.slice(0,35) + "…" : text;
}

export function exchangeMessages(report, limit = 3) {
  if (!report) return [];
  if (report.status === "unverified") return ["Exchange checks unavailable. " + report.error];
  if (report.status === "disagreement") return ["An exchange proof disagrees with SQLite. See --json."];
  const rank = r => Number(!!r.recordTraces)*8 + Number(!!r.pairs)*4 +
    Number(r.scope === "same-decision")*3 + Number(r.direct)*2 + Number(r.source === "caller");
  const rows = report.rows.filter(r => r.pairs || r.example).sort((a,b) => rank(b)-rank(a));
  if (!rows.length) return ["No matching write confirmed for the exchange checks. See --json."];
  const lines = ["After a reply or caller input",
    "  Compare newly queued writes. An earlier request can reach the adapter later. Replies are hypothetical."];
  for (const row of rows.slice(0,limit)) {
    const scope = !row.later ? "this decision only" : row.direct ? "this decision or later" : "later";
    lines.push("  " + row.event + " in " + row.receivedIn + " → " + row.operation + " · " + scope);
    const kept = [];
    for (const c of row.recordChecks ?? []) {
      if (c.status === "equal") kept.push(c.writePath);
      if (c.status === "differs") {
        const short = v => JSON.stringify(v).slice(0,48);
        lines.push("    Within one run · " + c.type + " · " + row.request + "." + c.requestPath +
          " " + short(c.before) + " → " + row.operation + "." + c.writePath + " " + short(c.after));
      }
      if (c.status === "open") lines.push("    Could not establish that " + c.type + " kept " + c.writePath);
    }
    for (const c of row.otherRecordDifferences ?? [])
      lines.push("    Within one run · " + c.type + " · " + c.writePath + " changed in SQLite. See --json.");
    if (kept.length) lines.push("    Same values as " + row.request + " · " + kept.join(", "));
    const fixed = row.request ? "matching request and reply" : "matching caller input";
    for (const [mode,label] of [["exchange","Equal across runs with " + fixed],
        ["sameKey","Also fixing the service key keeps"], ["sameStart","Also fixing all starting values keeps"]]) {
      const fields = row.fields.filter(f => f.determinedBy === mode).map(f => f.name);
      if (fields.length) lines.push("    " + label + " · " + fields.join(", "));
    }
    const pair = row.pairs?.[0];
    if (pair) {
      const name = pair.changed[0];
      lines.push("    SQLite replay · " + name + " " + show(pair.before,name) + " vs " + show(pair.after,name) +
        (pair.from === "writerQueue" ? " · changed a later " + pair.before.inputs.at(-1).event.kind :
          pair.alsoChanged.length ? " · changed " + pair.alsoChanged.join(", ") : ""));
    }
    const open = row.fields.filter(f => f.status === "open").map(f => f.name);
    if (open.length || row.omitted.length) lines.push("    Open · " + [...open,...row.omitted].join(", "));
  }
  if (report.rows.length > limit || rows.length < report.rows.length) lines.push("  More cases and search limits in --json.");
  return lines;
}

export function printExchanges(report) {
  for (const line of exchangeMessages(report)) console.log(" ",line);
}

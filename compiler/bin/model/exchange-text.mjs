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
  const rank = r => Number(!!r.pairs)*4 + Number(r.direct)*2 + Number(r.source === "caller");
  const rows = report.rows.filter(r => r.pairs || r.example).sort((a,b) => rank(b)-rank(a));
  if (!rows.length) return ["No matching write confirmed for the exchange checks. See --json."];
  const lines = ["What does the same request and reply, or caller input, fix across two runs?",
    "  Compare write fields only when both writes occur. Replies are hypothetical."];
  for (const row of rows.slice(0,limit)) {
    lines.push("  " + row.event + " in " + row.receivedIn + " → " + row.operation);
    for (const [mode,label] of [["exchange","Always equal"],["sameKey","Equal with the same service key"],
        ["sameStart","Equal with the same start"]]) {
      const fields = row.fields.filter(f => f.determinedBy === mode).map(f => f.name);
      if (fields.length) lines.push("    " + label + " · " + fields.join(", "));
    }
    const pair = row.pairs?.[0];
    if (pair) {
      const name = pair.changed[0];
      lines.push("    SQLite replay · " + name + " " + show(pair.before,name) + " vs " + show(pair.after,name) +
        (pair.alsoChanged.length ? " · changed " + pair.alsoChanged.join(", ") : ""));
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

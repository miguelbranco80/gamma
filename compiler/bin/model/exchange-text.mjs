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
  const rank = r => Number(!!r.earlierWrite?.example)*32 + Number(!!r.recordTraces)*8 + Number(!!r.pairs)*4 +
    Number(r.scope === "same-decision")*3 + Number(r.direct)*2 + Number(r.source === "caller");
  const rows = report.rows.filter(r => r.pairs || r.example).sort((a,b) => rank(b)-rank(a));
  const excluded = report.afterInput?.status === "proved" ? report.afterInput.excluded : [];
  if (!rows.length && !excluded.length) return ["No matching write confirmed for the exchange checks. See --json."];
  const lines = ["After a reply or caller input",
    "  Compare newly queued writes. An earlier request can reach the adapter later. Replies are hypothetical."];
  if (excluded.length) {
    lines.push("  Proved on a fresh instance, including all later decisions");
    for (const items of [...Map.groupBy(excluded,x => JSON.stringify([x.operation,x.receivedIn])).values()].slice(0,limit)) {
      const {operation,receivedIn} = items[0];
      lines.push("    No new " + operation + " after " + receivedIn + " handles " + items.map(x => x.event).join(" or "));
    }
  }
  for (const row of rows.slice(0,limit)) {
    const scope = !row.later ? "this decision only" : row.direct ? "this decision or later" : "later";
    lines.push("  " + row.event + " in " + row.receivedIn + " → " + row.operation + " · " + scope);
    const prior = row.earlierWrite;
    if (prior?.example) {
      const calls = prior.example.calls.slice(0,3).map(c => {
        const v = JSON.stringify(c.payload);
        return "#" + c.attemptId + (c.queuedBefore ? " queued earlier " : " queued here ") +
          (v.length > 52 ? v.slice(0,51) + "…" : v);
      });
      lines.push("    SQLite adapter after " + row.event + " · " + calls.join(", "));
    } else if (prior?.status === "excluded") {
      const why = { enter:"entry cancels it", noIncomingWrite:"no such write is issued into this state",
        oneLiveCall:"the reply retires the only live remote call" };
      lines.push("    No earlier pending write on this route survives here · " + why[prior.basis]);
    } else if (prior) lines.push("    Could not rule out an earlier pending write on this route.");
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

import { same, wireKey } from "./load.mjs";

function show(side, name) {
  const value = name.split(".").reduce((v,k) => v?.[wireKey(k)],side.write.payload);
  const text = JSON.stringify(value) ?? "absent";
  return text.length > 36 ? text.slice(0,35) + "…" : text;
}

export function exchangeMessages(report, limit = 3) {
  if (!report || report.tokenWrites && !report.rows.length && report.status==="analyzed") return [];
  if (report.status === "unverified") return ["Exchange checks unavailable. " + report.error];
  if (report.status === "disagreement") return ["An exchange proof disagrees with SQLite. See --json."];
  const handoff = r => r.pairs?.find(p => p.before.continuation &&
    p.before.continuation.resumed.requestAttempt === p.before.answer.attemptId);
  const batched = report.rows.some(r => r.example?.continuation || r.pairs?.some(p => p.before.continuation) ||
    r.recordTraces?.some(s => s.continuation));
  const rank = r => Number(!!r.earlierWrite?.example)*32 + Number(!!handoff(r))*24 +
    Number(batched && r.scope === "same-decision")*16 + Number(!!r.recordTraces)*8 + Number(!!r.pairs)*4 +
    Number(r.scope === "same-decision")*3 + Number(r.direct)*2 + Number(r.source === "caller");
  const rows = report.rows.filter(r => r.pairs || r.example).sort((a,b) =>
    Number(!!a.insertedInput) - Number(!!b.insertedInput) || rank(b)-rank(a));
  const excluded = report.afterInput?.status === "proved" ? report.afterInput.excluded : [];
  const immediate = report.afterInput?.status === "proved" ? report.afterInput.immediate ?? [] : [];
  const single = report.afterInput?.status === "proved" ? report.afterInput.single ?? [] : [];
  if (!rows.length && !excluded.length && !immediate.length && !single.length) return ["No matching write confirmed for the exchange checks. See --json."];
  const lines = ["After a reply or caller input",
    "  Compare newly queued writes. An earlier request can reach the adapter later. Replies are hypothetical."];
  for (const c of report.fixedFields?.claims.slice(0,limit) ?? []) {
    const name=c.operation+"."+c.field.slice(5);
    if (c.kind==="constant") {
      const absent=c.absent.map(k=>k.replace(/^saved\.?/,"").replace(/\.?\#isSome$/,"") || "saved value");
      lines.push("  Proved on fresh instances · "+name+" always carries "+JSON.stringify(c.value)+
        ". Absent in "+c.state+" · "+absent.join(", ")+".");
    } else if (c.kind==="checkedStart") {
      lines.push("  Proved after "+c.event+" in "+c.receivedIn+" · "+name+" matches "+
        c.event+c.from.input.slice(5)+". Reaching this write requires a match with "+c.start.slice(6)+".");
    } else {
      const source=c.from.input ? c.event+c.from.input.slice(5) : "the write queued by "+c.event;
      lines.push("  Proved after "+c.event+" in "+c.receivedIn+" · "+name+" keeps the value from "+source+
        " through later decisions.");
    }
  }
  if (batched) lines.push("  With two callers, the simulated host accepts an exact external answer for the queued item.");
  for (const [state,items] of [...Map.groupBy(single,q => q.state)].slice(0,limit)) {
    const names = items.slice(0,4).map(q=>q.operation).join(", ");
    lines.push("  In " + state + ", at most one live attempt per operation · " + names);
    lines.push("    Handling its reply retires that attempt. Other operations are checked separately.");
  }
  if (excluded.length) {
    lines.push("  Proved on a fresh instance, including all later decisions");
    for (const items of [...Map.groupBy(excluded,x => JSON.stringify([x.operation,x.receivedIn])).values()].slice(0,limit)) {
      const {operation,receivedIn} = items[0];
      lines.push("    No new " + operation + " after " + receivedIn + " handles " + items.map(x => x.event).join(" or "));
    }
  }
  for (const x of immediate.slice(0,limit))
    lines.push("  Proved on a fresh instance · " + x.event + " in " + x.receivedIn +
      " cannot queue " + x.operation + " in that decision. Later decisions are separate.");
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
      if (prior.example.timing) {
        const {request,timing} = prior.example;
        lines.push("    SQLite · #" + timing.retry + " was already queued when #" + request.attemptId +
          " answered. The two concurrent calls started " + timing.setupMs + " ms apart.");
      }
      lines.push("    SQLite adapter after " + row.event + " · " + calls.join(", "));
    } else if (prior?.status === "excluded") {
      const why = { enter:"entry cancels it", noIncomingWrite:"no such write is issued into this state",
        oneLiveCall:"the reply retires the only live remote call",
        onlyLiveOnRoute:"the reply retires the only live attempt on this route" };
      lines.push("    No earlier pending write on this route survives here · " + why[prior.basis]);
    } else if (prior) lines.push("    Could not rule out an earlier pending write on this route.");
    const transfer = handoff(row)?.before.continuation;
    if (transfer) lines.push("    " + transfer.resumed.event.kind + " resumed the first caller. The second was still waiting.");
    const kept = [], across = [];
    for (const c of row.recordChecks ?? []) {
      if (c.status === "equal") kept.push(c.writePath);
      const sample = row.recordTraces?.[c.trace];
      if (c.status === "differs" && sample?.continuation &&
          sample.continuation.resumed.requestAttempt >= sample.answer.attemptId) {
        across.push(c.writePath);
        continue;
      }
      if (c.status === "differs") {
        const short = v => JSON.stringify(v).slice(0,48);
        lines.push("    Within one run · " + c.type + " · " + row.request + "." + c.requestPath +
          " " + short(c.before) + " → " + row.operation + "." + c.writePath + " " + short(c.after));
      }
      if (c.status === "open") lines.push("    Could not establish that " + c.type + " kept " + c.writePath);
    }
    for (const c of row.otherRecordDifferences ?? [])
      lines.push("    Within one run · " + c.type + " · " + c.writePath + " changed in SQLite. See --json.");
    if (across.length && !row.pairs?.some(p => p.from === "secondCaller"))
      lines.push("    Changed across queued items · " + across.join(", "));
    if (kept.length) lines.push("    Same values as " + row.request + " · " + kept.join(", "));
    const fixed = row.request ? "matching request and reply" : "the same caller input";
    for (const [mode,label] of [["exchange","Equal across runs with " + fixed],
        ["sameKey","Also fixing the service key keeps"], ["sameStart","Also fixing all starting values keeps"]]) {
      const fields = row.fields.filter(f => f.determinedBy === mode).map(f => f.name);
      if (fields.length) lines.push("    " + label + " · " + fields.join(", "));
    }
    const common = new Set(row.fields.flatMap(f => f.derivation?.fixedArguments ?? []));
    if (common.size) lines.push("    With that input, queueing the write requires matching " +
      [...common].map(k => k.slice(6)).join(", ") + ".");
    const second = row.pairs?.find(p => p.from === "secondCaller");
    if (second) lines.push("    Changing the second ticket with identical Writer answers changed " + second.changed.join(", "));
    for (const p of row.pairs ?? []) {
      const {before:a,after:b} = p;
      const start = p.alsoChanged.includes("start") ? " Starting values also differed." : "";
      if (p.from === "repeatedCaller")
        lines.push("    Both runs received the same " + row.event + " input and queued no request. A later " + row.event +
          " differed across runs, as did " + p.changed.join(", ") + "." + start);
      if (p.from === "inputVariation") {
        const i = a.inputs.findIndex((s,j) => j && !same(s.event,b.inputs[j].event));
        if (i > 0) lines.push("    The " + a.inputs[i].event.kind + " input " +
          (i < a.anchor ? "before " : "after ") + row.event + " differed across runs, as did " + p.changed.join(", ") + "." + start);
      }
      if (p.from === "continuation") {
        const scope = p.samePrefix ? "Identical inputs through "+row.event :
          p.sameDecision ? "Matching "+row.event+" in the issuing decision" : "Matching "+row.event+" with other inputs changed";
        lines.push("    SQLite · "+scope+" · changed "+p.changed.join(", ")+"."+start);
      }
      if (p.from === "startVariation") {
        const what=p.change.service ? "service key " : "starting value ";
        const other=p.alsoChanged.includes("input schedule") ? " Other inputs differed too." : "";
        lines.push("    SQLite · Different "+what+p.change.key+" · changed "+p.changed.join(", ")+"."+other);
      }
    }
    const pair = row.pairs?.find(p => p.from !== "secondCaller");
    if (pair) {
      const name = pair.changed[0];
      lines.push("    SQLite replay · " + name + " " + show(pair.before,name) + " vs " + show(pair.after,name) +
        (pair.from === "writerQueue" ? " · changed a later " + pair.before.inputs.at(-1).event.kind :
          pair.alsoChanged.length ? " · changed " + pair.alsoChanged.join(", ") : ""));
    }
    const open = row.fields.filter(f => f.status === "open").map(f => f.name);
    if (open.length || row.omitted.length) lines.push("    Open · " + [...open,...row.omitted].join(", "));
  }
  const extra = rows.slice(limit).filter(r => r.insertedInput);
  for (const items of [...Map.groupBy(extra,r => JSON.stringify([r.operation,r.receivedIn])).values()].slice(0,limit)) {
    const {operation,receivedIn} = items[0];
    lines.push("  SQLite also reached " + operation + " after " +
      items.slice(0,4).map(r => r.event).join(" or ") + " in " + receivedIn + ".");
  }
  if (report.rows.length > limit || rows.length < report.rows.length) lines.push("  More cases and search limits in --json.");
  return lines;
}

export function printExchanges(report) {
  for (const line of exchangeMessages(report)) console.log(" ",line);
}

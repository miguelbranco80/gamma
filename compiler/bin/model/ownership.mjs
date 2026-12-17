// Follow whole handles on ordinary, independently committed attempts.
// A field match and custody of the whole handle are separate questions.
import { ArithmeticError, ContractError, ProtocolError, RefinementError } from "../../../runtime/src/index.ts";
import { actions, advance, starts } from "./decision-model.mjs";
import { compile, requireThat, same, wireKey } from "./load.mjs";
import { compareFields, compareOrigins } from "./ownership-choice.mjs";
import { dispatchClose, dispatchLines, printInitialPair } from "./ownership-dispatch.mjs";
import { confirm, follow } from "./ownership-store.mjs";
import { observe } from "./ownership-probe.mjs";
import { program } from "./upgrade-store.mjs";

const bounds = { depth: 8, decisions: 1024, replays: 16, arguments: 4, payloads: 3, replay: 0, elapsedMs: 86400000 };
const key = (reply, s) => JSON.stringify([reply, s.state, s.line, s.ordinal]);
const wire = slot => slot.split(".").map((k, i) => i && !k.startsWith("@") ? k : "value");
const origin = p => [p.state, ...p.slots[0].slice(1)].join(".");

function consistent({ sends, stays, fromHandle = [] }, { slots, sendLine, introduced, reads = [] }) {
  if (introduced || !sends.some(s => same(slots[0], wire(s.slot)) &&
    (sendLine === undefined || s.line === sendLine))) return false;
  if (!fromHandle.every(({ argument, field }) => reads.some(r =>
    r.argument === wireKey(argument) && r.field === wireKey(field) && !r.different))) return false;
  return slots.slice(1).every((to, i) => stays.some(s => same(slots[i], wire(s.from)) && same(to, wire(s.to))));
}

function message(site, sample) {
  const { introduced, trace, command } = sample;
  const verb = introduced.received ? "received" : "built";
  const when = introduced.index === trace.length - 1 ? "inside the reply handler" :
    "during " + introduced.event + ", after the request was queued";
  const earlier = introduced.alsoClosed;
  const extra = earlier?.resource === site.resource && same(earlier.handle, sample.handle)
    ? " Attempt #" + earlier.attemptId + " had already closed an equal " + site.resource + "." : "";
  return site.reply + " for #" + command.attemptId + " closed a " + site.resource + " " + verb + " " + when + "." +
    extra + (site.guarded ? " The declared key matched." : "");
}

async function search(compiler, file, digest, targets, report, gaps) {
  const p = await program(compiler, file);
  requireThat(!p.machine.local, "A local transfer requires a peer");
  const runtime = new URL("./ownership-probe.mjs", import.meta.url).href;
  const build = await compile(compiler, file, runtime, { observeReleases: true });
  requireThat(p.info.digest === build.digest && (!digest || digest === build.digest), "Build changed during ownership review");
  const name = Object.keys(build.bindings).find(k => k.endsWith("Machine") && build.bindings[k]?.name === p.machine.name);
  const plain = await program(compiler, file, p);
  const pair = { plain: plain.machine, observed: build.observed[name], closes: build.observed.$releases,
    fieldSources: build.observed.$fieldSources, layout: p.layout };
  requireThat(pair.plain && pair.observed && Array.isArray(pair.closes) && pair.fieldSources instanceof WeakMap,
    "Missing handle observer");
  report.digest = build.digest;
  const bySite = new Map(targets);
  const run = (stats, gaps, visit) => walk(p, pair, stats, gaps, (reply, close, history) => {
    const id = key(reply, close);
    const site = bySite.get(id);
    return site && visit(site, history, id);
  });
  run(report, gaps, (row, history, id) => {
    if (!targets.has(id)) return;
    const proposal = follow(pair, row, history);
    // An equal-looking history can differ only in its ownership
    // path. Keep looking after the first successful direct move.
    if (!row.sample || proposal.introduced) {
      report.replays++;
      const sample = confirm(pair, row, history, proposal);
      // Two nominal types can have the same representation.
      const earlier = sample.introduced?.alsoClosed;
      if (earlier) {
        const id = key(earlier.reply, earlier);
        earlier.resource = bySite.get(id)?.resource;
      }
      if (row.continuity.status === "carried" && !consistent(row.continuity, sample)) {
        report.status = "disagreement";
        report.error = "The committed handle path contradicts the source proof for " + row.reply;
        row.sample = sample;
        return true;
      }
      row.sample = sample;
      if (sample.introduced) row.message = message(row, sample);
      if (row.message || row.continuity.status === "carried") targets.delete(id);
      return !targets.size;
    }
  });
  if (report.error) return;
  const choice = compareOrigins(report.sites, pair, run, consistent);
  if (choice) report.choice = choice;
  if (choice?.witness) {
    const { reply, resource, paths, equalFields } = choice.witness;
    choice.message = "The same " + reply.event.kind + " for #" + reply.event.attemptId +
      " closed the " + resource + " originally in " + paths.map(origin).join(" or ") + "." +
      (equalFields ? " Both had identical fields." : "");
  }
  if (choice?.status === "disagreement") {
    report.status = "disagreement";
    report.error = choice.error;
    return;
  }
  const field = compareFields(report.sites, pair, run, consistent);
  if (field) report.fieldSource = field;
  if (field?.witness) {
    const dispatch = await dispatchClose(p,pair,report.sites,field.witness,consistent);
    if (dispatch) field.dispatch = dispatch;
  }
  const disagreement = [field,field?.dispatch].find(x=>x?.status==="disagreement");
  if (disagreement) {
    report.status = "disagreement";
    report.error = disagreement.error;
  }
}

// Each search gets its own queue and budget. A pair or field mismatch
// cannot crowd out the confirmation of a different close site.
function walk(p, pair, report, gaps, visit) {
  const steps = [];
  const observed = { ...p, machine: observe(pair, steps) };
  const todo = [{ path: [] }];
  for (const { frame, path } of todo) {
    const choices = frame ? actions([observed], [frame], bounds, gaps) : starts([observed], bounds);
    for (const input of choices) {
      if (report.decisions >= bounds.decisions || report.replays >= bounds.replays) {
        gaps.add("Ownership search budget");
        return;
      }
      report.decisions++;
      const { event } = input;
      if (/::(Expired|UncertainCrash)$/.test(event?.kind)) continue;
      if (event?.kind.endsWith("::TimedOut")) {
        const cmd = frame.pending.find(c => c.attemptId === event.attemptId);
        if (input.atMs < frame.now + cmd.timeoutMs) continue;
      }
      try {
        pair.closes.length = 0;
        steps.length = 0;
        const next = advance(observed, frame, input);
        if (!next.frame || steps.length !== 1 || next.frame.deferred.length || steps[0].step.deferred) continue;
        const { closes } = steps[0];
        const history = [...path, { input, ...steps[0] }];
        if (closes.length === 1 && event?.attemptId !== undefined) {
          if (visit(event.kind, closes[0], history)) return;
        }
        if (!next.observation.done && history.length <= bounds.depth) todo.push({ frame: next.frame, path: history });
      } catch (e) {
        if (!(e instanceof ArithmeticError || e instanceof ContractError ||
              e instanceof ProtocolError || e instanceof RefinementError)) throw e;
        report.rejected++;
      }
    }
  }
}

// Only compare a fresh launch and immediate reply. A timeout may have
// replaced either attempt before a later close in the same state.
function initialPairs(source,report) {
  const pairs = source.requestSources.releases.filter(r=>r.initialPair)
    .map(r=>({reply:r.reply,resource:r.resource,...r.initialPair}));
  if (!pairs.length) return;
  report.initialPairs = pairs;
  const f = report.fieldSource, w = f?.witness;
  if (!w || w.queued!==0 || w.trace.length!==2) return;
  const p = pairs.find(row=>row.reply===w.reply);
  if (!p) return;
  const first = p.issued[w.command.attemptId-1];
  const read = w.reads.find(r=>r.argument===wireKey(p.argument) && r.field===wireKey(p.field));
  const d = f.dispatch;
  let ok = w.state===p.state && w.resource===p.resource && w.line===p.closeLine && w.ordinal===p.ordinal &&
    same(w.slots[0],wire(p.closed)) && w.nextState===p.next && first?.slot===p.retained &&
    w.sendLine===first.line && read?.different && same(read.slot,wire(p.retained));
  if (ok && d?.status==="replayed") {
    const sibling = p.issued[d.cancelled-1];
    ok = sibling?.slot===p.closed && sibling.line===d.cancelledLine && d.sendLine===p.sendLine &&
      d.carried.state===p.next && same(d.carried.slot,wire(p.carried)) &&
      d.carried.closeLine===p.nextCloseLine && d.carried.ordinal===p.nextOrdinal && d.terminal===p.terminal;
    if (ok) d.checkedInitialPair = true;
  }
  if (!ok) {
    report.status="disagreement";
    report.error="The SQLite ownership trace contradicts the initial write proof for "+p.reply;
  }
}

export async function ownership(compiler, file, source, digest) {
  const sites = [], targets = new Map(), gaps = new Set();
  const report = { status: "unverified", sites, bounds, decisions: 0, replays: 0, rejected: 0,
    scope: "Fresh starts, ordinary simulated replies and intact SQLite state. The proof concerns the complete handle saved with the attempt, conditional on a close. Rebuilding a record may be intentional. Neither custody nor key equality authenticates the job or the reply." };
  try {
    for (const r of source?.requestSources?.releases ?? []) for (const s of r.sites) {
      if (!s.continuity) continue;
      const row = { reply: r.reply, resource: r.resource, guarded: r.links.some(l => l.guarded), ...s };
      const id = key(r.reply, s);
      requireThat(!targets.has(id), "Ambiguous release site");
      sites.push(row);
      targets.set(id, row);
    }
    if (!targets.size) return;
    await search(compiler, file, digest, targets, report, gaps);
    if (!report.error) initialPairs(source,report);
    if (!report.error) report.status = sites.some(s => s.sample) ? "sampled" : "unverified";
  } catch (error) { report.error = error.message; }
  report.gaps = [...gaps];
  return report;
}

export function printOwnership(report, log = console.log) {
  if (!report) return;
  if (report.error) { log("  Could not confirm handle continuity. " + report.error); return; }
  for (const p of report.initialPairs??[]) printInitialPair(p,log);
  const carried = report.sites.filter(s => s.continuity.status === "carried" && s.sample);
  const changes = report.sites.filter(s => s.message);
  if (carried.length) log("  At " + carried.length + " sampled close " + (carried.length === 1 ? "site" : "sites") +
    ", the code always carries the whole handle from the issuing decision on fresh starts.");
  const direct = carried.flatMap(s => (s.continuity.fromHandle ?? []).map(({ argument, field }) =>
    "    If " + s.reply + " closes a " + s.resource + " at L" + s.line + "#" + s.ordinal +
    ", request." + argument + " came from that same handle's " + field + " field."));
  for (const line of direct.slice(0, 3)) log(line);
  for (const s of changes.slice(0, 3)) log("  SQLite · " + s.message);
  if (changes.length) log("    Replies were simulated. Rebuilding a handle can be intentional.");
  const c = report.choice;
  if (c?.status === "replayed" && c.witness) {
    log("  SQLite · " + c.message);
    const route = p => (p.inputs.map(i => i.event.kind).join(" → ") || "no intervening input") + " → " + origin(p);
    log("    Same claim and simulated reply · " + c.witness.paths.map(route).join(" · "));
  } else if (c?.error) log("  Could not compare close paths. " + c.error);
  const f = report.fieldSource;
  if (f?.status === "replayed" && f.witness) log("  SQLite · " + f.message);
  else if (f?.error) log("  Could not trace the request field. " + f.error);
  if (f?.dispatch?.status==="replayed") {
    for (const line of dispatchLines(f,false)) log("    "+line);
    log("    Fresh SQLite launch. The late reply for #"+f.dispatch.cancelled+
      " changed nothing. The cancelled write may already have taken effect.");
  }
  const open = report.sites.length - carried.length - changes.length;
  if (open) log("  No confirmed ownership result at " + open + " other close " + (open === 1 ? "site." : "sites."));
}

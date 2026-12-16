// A handle held since issue can still be one of several. Look for a
// precise contrast, never infer uniqueness from failing to find one.
import { hash, requireThat, same } from "./load.mjs";
import { canHoldTwo } from "./ownership-field.mjs";
import { confirm, follow } from "./ownership-store.mjs";

function canVary(sites) {
  const slots = new Map();
  for (const { reply, state, continuity } of sites) {
    if (continuity.status !== "carried") return true;
    const key = JSON.stringify([reply, state]);
    for (const { slot } of continuity.sends) {
      if (slots.has(key) && slots.get(key) !== slot) return true;
      slots.set(key, slot);
    }
  }
  return false;
}

function path(site, sample) {
  const { slots, handle, trace, queued, nextState } = sample;
  const { state, line, ordinal } = site;
  return { state, line, ordinal, slots, handle, inputs: trace.slice(queued + 1, -1), nextState };
}

export function compareOrigins(sites, pair, run, consistent) {
  if (!canVary(sites)) return;
  const stats = { status: "unverified", decisions: 0, replays: 0, rejected: 0 };
  const gaps = new Set(), seen = new WeakMap();
  try {
    run(stats, gaps, (site, history) => {
      const proposal = follow(pair, site, history);
      if (proposal.introduced) return;
      // Histories in one traversal share the exact prefix object.
      // The same attempt number in a different prefix never qualifies.
      const issue = history[proposal.queued];
      if (!seen.has(issue)) seen.set(issue, []);
      const candidates = seen.get(issue);
      const reply = history.at(-1).input;
      const first = candidates.find(c => same(c.reply, reply));
      if (!first) {
        candidates.push({ site, history, proposal, reply });
        return;
      }
      if (same(first.proposal.slots[0], proposal.slots[0])) return;
      const pairOfPaths = [first, { site, history, proposal }];
      const samples = [];
      // Reserve both slots even when the first guarded replay rejects.
      stats.replays += 2;
      for (const candidate of pairOfPaths) {
        const s = confirm(pair, candidate.site, candidate.history, candidate.proposal, true);
        const proof = candidate.site.continuity;
        if (proof.status === "carried" && !consistent(proof, s)) {
          stats.status = "disagreement";
          stats.error = "A replayed ownership path contradicts the source proof for " + site.reply;
          return true;
        }
        samples.push(s);
      }
      const [a, b] = samples;
      requireThat(a.issue && same(a.issue, b.issue), "Different SQLite checkpoints at handoff");
      requireThat(same(a.trace.at(-1), b.trace.at(-1)) && same(reply, a.trace.at(-1)),
        "Different incoming reply");
      const paths = [path(first.site, a), path(site, b)];
      requireThat(!same(paths[0].inputs, paths[1].inputs), "No change after handoff");
      const { rows, ...handoff } = a.issue;
      stats.witness = { handoff, rowsDigest: hash(JSON.stringify(rows)), reply, paths,
        resource: site.resource, guarded: site.guarded, restarted: true, equalFields: same(a.handle, b.handle) };
      stats.status = "replayed";
      return true;
    });
  } catch (e) { stats.error = e.message; }
  stats.gaps = [...gaps];
  return stats;
}

function describe(w) {
  const read = w.reads.find(r => r.different);
  const slot = path => [w.state, ...path.slice(1)].join(".");
  return "When " + w.command.kind + " #" + w.command.attemptId + " was queued, " + slot(read.slot) +
    "." + read.field + " supplied request." + read.argument + ". The simulated " +
    w.reply.split("::")[1] + " reply closed the " + w.resource +
    " originally in " + slot(w.slots[0]) + "." + (same(read.handle, w.handle) ? " Both had identical fields." : "");
}

// A first matching release cannot rule out a later, crossed retry.
// Keep this budget separate from the single-site and paired searches.
export function compareFields(sites, pair, run, consistent) {
  const gaps = new Set();
  const stats = { status: "unverified", decisions: 0, replays: 0, rejected: 0, comparisons: 0,
    scope: "One SQLite history with simulated replies. A request field read from one of several saved handles of the same type. No intended pairing is assumed. Absence of an example does not establish a match." };
  try {
    const candidates = new Set(sites.filter(site => canHoldTwo(pair, site)));
    if (!candidates.size) return;
    run(stats, gaps, (site, history) => {
      if (!candidates.has(site)) return;
      const proposal = follow(pair, site, history);
      if (!proposal.reads?.length) return;
      stats.comparisons++;
      if (!proposal.reads.some(r => r.different)) return;
      stats.replays++;
      const sample = confirm(pair, site, history, proposal, true);
      if (site.continuity.status === "carried" && !consistent(site.continuity, sample)) {
        stats.status = "disagreement";
        stats.error = "A request field replay contradicts the source proof for " + site.reply;
        return true;
      }
      const { issue: { rows, ...handoff }, ...observed } = sample;
      const { reply, resource, state, line, ordinal, guarded } = site;
      stats.witness = { reply, resource, state, line, ordinal, guarded, handoff, rowsDigest: hash(JSON.stringify(rows)), ...observed };
      stats.message = describe(stats.witness);
      stats.status = "replayed";
      return true;
    });
  } catch (e) { stats.error = e.message; }
  stats.gaps = [...gaps];
  return stats;
}

// A handle held since issue can still be one of several. Look for a
// precise contrast, never infer uniqueness from failing to find one.
import { hash, requireThat, same } from "./load.mjs";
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
      const proposal = follow(history);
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
        const s = confirm(pair, candidate.history, candidate.proposal, true);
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

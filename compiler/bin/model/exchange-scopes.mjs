// Keep the original question, which quantifies over the whole suffix
// including retries and later items. Only a genuinely mixed suffix needs
// a second question restricted to writes issued by this very decision.
// Keep every direct site, route and possible issuing site, even when the
// replay only demonstrates that one of them can actually run.
export function withDecisionScopes(groups, bounds, gaps) {
  const all = groups.slice();
  for (const g of groups) {
    if (g.row.reason || !g.row.direct || !g.row.later) continue;
    if (all.length >= bounds.groups) { gaps.add("decision scopes"); break; }
    all.push({ ...g, targets: g.targets.filter(t => t.direct),
      row: { ...g.row, scope: "same-decision", later: false, fields: [] } });
  }
  return all;
}

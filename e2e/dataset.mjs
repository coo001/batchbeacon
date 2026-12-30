// Deterministic synthetic records. No real data. Same seed gives the same rows on every machine.
export function makeRows(count, groups = 8, seed = 20270101) {
  let s = seed >>> 0;
  const next = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0);
  const rows = [];
  for (let i = 0; i < count; i++) rows.push({group: `g${(next() >>> 16) % groups}`, value: ((next() >>> 12) % 201) - 40});
  return rows;
}
// Independent aggregation (plain Map, no BatchBeacon code) used to cross-check results.
export function referenceAggregate(rows, switchAt, secondHalf) {
  const apply = (t, v) => t.kind === 'scale' ? v * t.factor : t.kind === 'clamp' ? Math.min(t.max, Math.max(t.min, v)) : t.kind === 'offset' ? v + t.add : v;
  const map = new Map();
  rows.forEach((r, i) => {
    const v = i < switchAt ? r.value : apply(secondHalf, r.value);
    const g = map.get(r.group) ?? {group: r.group, count: 0, sum: 0, min: v, max: v};
    g.count++; g.sum += v; g.min = Math.min(g.min, v); g.max = Math.max(g.max, v); map.set(r.group, g);
  });
  return [...map.values()].sort((a, b) => a.group < b.group ? -1 : a.group > b.group ? 1 : 0);
}

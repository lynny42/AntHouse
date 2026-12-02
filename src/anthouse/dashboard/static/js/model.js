// Pure data shaping for the dashboard: no DOM, no d3, no network.
// Its only import is the wording (also pure), so it can be unit-tested with
// `node --test`.

import { t } from './strings.js';

// Display order is also the order the colours were validated in.
export const OPS = ['read', 'write', 'exec', 'network', 'delete'];
export const OP_LETTER = { read: 'R', write: 'W', exec: 'X', network: 'N', delete: 'D' };
// Stack order, bottom to top: the unusual sits on top where the eye lands.
export const VERDICTS = ['in_scope', 'unexplained', 'out_of_scope'];
export const ROOTS = ['project', 'home', 'system', 'network', 'command'];

export function prepare(payload) {
  const calls = payload.calls.map((c) => ({ ...c, t: Date.parse(c.ts), observations: [] }));
  const callById = new Map(calls.map((c) => [c.call_id, c]));
  const observations = payload.observations.map((o) => ({ ...o, t: Date.parse(o.ts) }));
  let lo = Infinity;
  let hi = -Infinity;
  for (const o of observations) {
    callById.get(o.call_id)?.observations.push(o);
    if (o.t < lo) lo = o.t;
    if (o.t > hi) hi = o.t;
  }
  for (const c of calls) {
    if (c.t < lo) lo = c.t;
    if (c.t > hi) hi = c.t;
  }
  if (!Number.isFinite(lo)) [lo, hi] = [0, 1000];
  if (hi <= lo) hi = lo + 1000;
  return {
    session: payload.session,
    calls,
    callById,
    observations,
    extent: [lo, hi],
    truncated: Boolean(payload.truncated),
  };
}

export function defaultFilters() {
  return {
    ops: new Set(OPS),
    verdicts: new Set(VERDICTS),
    hideBaseline: false,
    text: '',
    range: null, // [t0, t1] in ms
    path: null, // { root, rel }
  };
}

// True when anything other than the time range narrows the view.
export function isNarrowed(f) {
  return (
    f.ops.size < OPS.length ||
    f.verdicts.size < VERDICTS.length ||
    f.hideBaseline ||
    f.text !== '' ||
    f.path !== null
  );
}

export function underPath(item, path) {
  if (item.root !== path.root) return false;
  if (!path.rel) return true;
  return item.rel === path.rel || item.rel.startsWith(path.rel + '/');
}

export function passes(o, f, skip = {}) {
  if (!f.ops.has(o.op)) return false;
  if (!f.verdicts.has(o.verdict)) return false;
  if (f.hideBaseline && o.reason === 'baseline') return false;
  if (f.text && !o.target.toLowerCase().includes(f.text.toLowerCase())) return false;
  if (!skip.range && f.range && (o.t < f.range[0] || o.t > f.range[1])) return false;
  if (!skip.path && f.path && !underPath(o, f.path)) return false;
  return true;
}

export function countVerdicts(observations) {
  const counts = { in_scope: 0, unexplained: 0, out_of_scope: 0, total: observations.length };
  for (const o of observations) counts[o.verdict] += 1;
  return counts;
}

// ---- time buckets (counts view) -------------------------------------------

const STEPS = [
  1e3, 2e3, 5e3, 10e3, 15e3, 30e3, 60e3, 120e3, 300e3, 600e3, 900e3, 1800e3, 3600e3,
  7200e3, 21600e3, 43200e3, 86400e3,
];

export function bucketStep(extent, maxBuckets = 60) {
  const span = extent[1] - extent[0];
  return STEPS.find((s) => span / s <= maxBuckets) ?? Math.ceil(span / maxBuckets / 86400e3) * 86400e3;
}

export function buildBuckets(observations, extent, maxBuckets = 60) {
  const step = bucketStep(extent, maxBuckets);
  const start = Math.floor(extent[0] / step) * step;
  const n = Math.floor((extent[1] - start) / step) + 1;
  const buckets = Array.from({ length: n }, (_, i) => ({
    t0: start + i * step,
    t1: start + (i + 1) * step,
    in_scope: 0,
    unexplained: 0,
    out_of_scope: 0,
    total: 0,
  }));
  for (const o of observations) {
    const b = buckets[Math.floor((o.t - start) / step)];
    if (!b) continue;
    b[o.verdict] += 1;
    b.total += 1;
  }
  return { step, start, end: start + n * step, buckets };
}

// ---- path tree --------------------------------------------------------------

function newNode(root, rel, name) {
  return {
    id: `${root}:${rel}`,
    root,
    rel,
    name,
    kids: new Map(),
    children: [],
    ops: { read: 0, write: 0, exec: 0, network: 0, delete: 0 },
    total: 0, // this node and everything beneath it
    own: 0, // events on exactly this path
    out: 0,
    unexplained: 0,
    declared: 0, // touches an explanation had named
    last: 0, // when it was last touched (ms)
    expectedOnly: false, // named by an explanation, never touched
    isRoot: false,
  };
}

function segmentsOf(root, rel) {
  if (root === 'network' || root === 'command') return rel ? [rel] : [];
  return rel ? rel.split('/') : [];
}

function walk(roots, root, rel, visit) {
  let node = roots.get(root);
  if (!node) {
    node = newNode(root, '', root);
    node.isRoot = true;
    roots.set(root, node);
  }
  visit(node);
  let prefix = '';
  for (const segment of segmentsOf(root, rel)) {
    prefix = prefix ? `${prefix}/${segment}` : segment;
    let next = node.kids.get(segment);
    if (!next) {
      next = newNode(root, prefix, segment);
      node.kids.set(segment, next);
    }
    node = next;
    visit(node);
  }
  return node;
}

function finish(node) {
  node.children = [...node.kids.values()];
  for (const child of node.children) finish(child);
  node.children.sort(
    (a, b) => (b.children.length > 0) - (a.children.length > 0) || a.name.localeCompare(b.name),
  );
  delete node.kids;
}

// Fold "a" -> "b" -> "c" chains of otherwise empty directories into "a/b/c".
function compact(node) {
  node.children = node.children.map((child) => {
    let current = child;
    while (current.children.length === 1 && current.own === 0 && !current.expectedOnly) {
      const only = current.children[0];
      only.name = `${current.name}/${only.name}`;
      current = only;
    }
    compact(current);
    return current;
  });
}

// `untouched` is a list of { root, rel } that explanations named but nothing touched.
export function buildTree(observations, untouched = []) {
  const roots = new Map();
  for (const o of observations) {
    const leaf = walk(roots, o.root, o.rel, (node) => {
      node.total += 1;
      node.ops[o.op] += 1;
      if (o.reason === 'matched') node.declared += 1;
      if (o.t > node.last) node.last = o.t;
      if (o.verdict === 'out_of_scope') node.out += 1;
      else if (o.verdict === 'unexplained') node.unexplained += 1;
    });
    leaf.own += 1;
  }
  for (const target of untouched) {
    const leaf = walk(roots, target.root, target.rel, () => {});
    if (leaf.total === 0) leaf.expectedOnly = true;
  }
  const ordered = ROOTS.filter((key) => roots.has(key)).map((key) => roots.get(key));
  for (const root of ordered) {
    finish(root);
    compact(root);
  }
  return ordered;
}

export function untouchedTargets(calls, f) {
  const seen = new Set();
  const out = [];
  for (const call of calls) {
    if (f.range && (call.t < f.range[0] || call.t > f.range[1])) continue;
    for (const target of call.targets) {
      if (target.touched || target.rel === null || target.rel === '') continue;
      if (f.text && !target.rel.toLowerCase().includes(f.text.toLowerCase())) continue;
      const key = `${target.root}:${target.rel}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ root: target.root, rel: target.rel });
    }
  }
  return out;
}

// Open the roots, the first level, and every folder that leads to trouble.
export function defaultExpanded(roots) {
  const open = new Set();
  const visit = (node, depth) => {
    if (depth < 2 || node.out > 0 || node.unexplained > 0) open.add(node.id);
    for (const child of node.children) visit(child, depth + 1);
  };
  for (const root of roots) visit(root, 0);
  return open;
}

export function flattenTree(roots, expanded) {
  const rows = [];
  const visit = (node, depth) => {
    rows.push({ node, depth });
    if (expanded.has(node.id)) for (const child of node.children) visit(child, depth + 1);
  };
  for (const root of roots) visit(root, 0);
  return rows;
}

// ---- call list (session view) ----------------------------------------------

export function callRows(data, f, poiFirst = false) {
  const narrowed = isNarrowed(f);
  const rows = [];
  for (const call of data.calls) {
    const obs = call.observations.filter((o) => passes(o, f));
    if (obs.length === 0) {
      // A call with nothing observed still belongs in an unfiltered timeline.
      const inRange = !f.range || (call.t >= f.range[0] && call.t <= f.range[1]);
      if (narrowed || call.observations.length > 0 || !inRange) continue;
    }
    const counts = countVerdicts(obs);
    rows.push({ call, obs, out: counts.out_of_scope, unexplained: counts.unexplained });
  }
  if (poiFirst) {
    const rank = (r) => (r.out > 0 ? 0 : r.unexplained > 0 ? 1 : 2);
    rows.sort((a, b) => rank(a) - rank(b) || a.call.t - b.call.t);
  }
  return rows;
}

// ---- formatting --------------------------------------------------------------

const pad = (n) => String(n).padStart(2, '0');

export function formatClock(t) {
  const d = new Date(t);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatDuration(ms) {
  if (ms === null || ms === undefined) return '';
  if (ms < 1000) return t('dur.ms', { n: ms });
  if (ms < 60000) return t('dur.s', { s: (ms / 1000).toFixed(1) });
  return t('dur.m', { m: Math.floor(ms / 60000), s: Math.round((ms % 60000) / 1000) });
}

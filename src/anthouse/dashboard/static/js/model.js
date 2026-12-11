// Pure data shaping for the dashboard: no DOM, no d3, no network.
// Its only import is the wording (also pure), so it can be unit-tested with
// `node --test`.

import { getLang, t } from './strings.js';

// Display order is also the order the colours were validated in.
export const OPS = ['read', 'write', 'exec', 'network', 'delete'];
export const OP_LETTER = { read: 'R', write: 'W', exec: 'X', network: 'N', delete: 'D' };
// Stack order, bottom to top: the unusual sits on top where the eye lands.
export const VERDICTS = ['in_scope', 'unexplained', 'out_of_scope'];
export const ROOTS = ['project', 'home', 'system', 'network', 'command'];

// The sentences of an explanation: what a model wrote to be read.
const SENTENCES = ['headline', 'task', 'goal', 'action_summary', 'enables', 'future_use', 'risk_reason'];

// An explanation as the page shows it in `lang`: each sentence from the
// translation on record when there is one, as it was written otherwise.
// `written` keeps the original; anything that reads a sentence for what it
// means (not to show it) reads that one. Risk and confidence are codes and
// are never taken from a translation.
export function explained(intent, lang = getLang()) {
  if (!intent) return intent;
  const written = intent.written ?? intent;
  const other = written.alt?.[lang] ?? {};
  const shown = { ...written, written, isTranslated: false, isMissing: Boolean(other.missing) };
  for (const field of SENTENCES) {
    if (typeof other[field] !== 'string') continue;
    shown[field] = other[field];
    shown.isTranslated = true;
  }
  if (Array.isArray(other.before)) {
    shown.before = other.before;
    shown.isTranslated = true;
  }
  return shown;
}

// Put every explanation of the session in `lang`. Run again when the language changes.
export function localise(data, lang = getLang()) {
  for (const call of data.calls) {
    call.intent = explained(call.intent, lang);
    for (const target of call.targets ?? []) {
      if (target.whyWritten === undefined) target.whyWritten = target.why ?? '';
      target.why = target.why_alt?.[lang] ?? target.whyWritten;
    }
  }
  // Explanations with a sentence still only in the other language.
  data.waiting = data.untranslated?.[lang] ?? 0;
  return data;
}

export function prepare(payload) {
  const calls = payload.calls.map((c) => ({
    ...c,
    ...(c.targets ? { targets: c.targets.map((target) => ({ ...target })) } : {}),
    t: Date.parse(c.ts),
    observations: [],
  }));
  const callById = new Map(calls.map((c) => [c.call_id, c]));
  const observations = payload.observations.map((o) => ({ ...o, t: Date.parse(o.ts) }));
  // Seen while watching the processes, but not tied to any request: counted
  // everywhere an action is, and listed on their own so they can be looked at.
  const loose = [];
  let lo = Infinity;
  let hi = -Infinity;
  for (const o of observations) {
    const call = callById.get(o.call_id);
    if (call) call.observations.push(o);
    else loose.push(o);
    if (o.t < lo) lo = o.t;
    if (o.t > hi) hi = o.t;
  }
  for (const c of calls) {
    if (c.t < lo) lo = c.t;
    if (c.t > hi) hi = c.t;
  }
  if (!Number.isFinite(lo)) [lo, hi] = [0, 1000];
  if (hi <= lo) hi = lo + 1000;
  return localise({
    session: payload.session,
    calls,
    callById,
    observations,
    loose,
    extent: [lo, hi],
    truncated: Boolean(payload.truncated),
    untranslated: payload.untranslated ?? {},
  });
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

// Why an action counted as ordinary with no explanation naming it: a read
// inside the project, something nobody had to be asked about, or a program a
// command's own programs started.
export const ROUTINE_REASONS = new Set(['baseline', 'routine', 'os_helper']);

export function passes(o, f, skip = {}) {
  if (!f.ops.has(o.op)) return false;
  if (!f.verdicts.has(o.verdict)) return false;
  if (f.hideBaseline && ROUTINE_REASONS.has(o.reason)) return false;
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

export function callRows(data, f) {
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
  return rows;
}

// The actions tied to no request that pass the filters, oldest first.
export function looseRows(data, f) {
  return data.loose.filter((o) => passes(o, f));
}

// How many requests need a look, counted the way the at-a-glance page counts
// them: a request with any action outside its explanation is "out of scope";
// one whose only flagged actions had no explanation is "unexplained".
export function requestCounts(rows) {
  const counts = { total: rows.length, out_of_scope: 0, unexplained: 0 };
  for (const row of rows) {
    if (row.out > 0) counts.out_of_scope += 1;
    else if (row.unexplained > 0) counts.unexplained += 1;
  }
  return counts;
}

// The risk on show for a request: the explanation's (already no lower than
// what the input shows), or what the input shows when there is no explanation.
export function riskOf(call) {
  return call.intent?.risk ?? call.floor?.level ?? null;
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

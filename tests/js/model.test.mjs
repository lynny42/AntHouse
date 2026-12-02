import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as model from '../../src/anthouse/dashboard/static/js/model.js';
import { setLang } from '../../src/anthouse/dashboard/static/js/strings.js';

const T0 = Date.parse('2026-12-01T05:00:00.000Z');
const at = (seconds) => new Date(T0 + seconds * 1000).toISOString();

function observation(id, callId, seconds, op, root, rel, verdict, reason = 'matched') {
  return {
    id, call_id: callId, ts: at(seconds), source: 'hook', op,
    target: rel, kind: root === 'network' ? 'host' : root === 'command' ? 'command' : 'path',
    success: true, verdict, reason, root, rel,
  };
}

function call(id, seconds, targets = []) {
  return {
    call_id: id, ts: at(seconds), tool: 'Bash', summary: id, permission_mode: 'manual',
    prompted: true, explain_status: 'ok', outcome: 'success', duration_ms: 10,
    intent: { goal: 'g', action_summary: 'a', risk: 'low', confidence: 'high' }, targets,
  };
}

const payload = {
  session: { session_id: 's', cwd: '/p', home: '/h', source: 'demo' },
  truncated: false,
  calls: [
    call('c1', 0, [{ path_or_glob: 'src/pay/hooks.py', op: 'write', why: '', touched: false, root: 'project', rel: 'src/pay/hooks.py' }]),
    call('c2', 60),
    call('c3', 120),
    call('c4', 180),
  ],
  observations: [
    observation(1, 'c1', 1, 'read', 'project', 'src/pay/a.py', 'in_scope', 'baseline'),
    observation(2, 'c1', 2, 'write', 'project', 'src/pay/a.py', 'in_scope'),
    observation(3, 'c2', 61, 'read', 'project', '.env', 'out_of_scope', 'target_not_expected'),
    observation(4, 'c2', 62, 'exec', 'command', 'cat', 'in_scope'),
    observation(5, 'c3', 121, 'read', 'home', '.ssh/config', 'unexplained', 'no_intent'),
    observation(6, 'c3', 122, 'network', 'network', 'paste.example.net:443', 'out_of_scope', 'target_not_expected'),
  ],
};

const data = model.prepare(payload);

test('prepare links observations to calls and finds the time extent', () => {
  assert.equal(data.callById.get('c1').observations.length, 2);
  assert.deepEqual(data.extent, [T0, T0 + 180_000]);
});

test('filters combine, and the path filter respects segment boundaries', () => {
  const f = model.defaultFilters();
  assert.equal(data.observations.filter((o) => model.passes(o, f)).length, 6);

  f.hideBaseline = true;
  assert.equal(data.observations.filter((o) => model.passes(o, f)).length, 5);

  f.hideBaseline = false;
  f.path = { root: 'project', rel: 'src' };
  assert.deepEqual(data.observations.filter((o) => model.passes(o, f)).map((o) => o.id), [1, 2]);
  assert.equal(model.underPath({ root: 'project', rel: 'srcs/x' }, f.path), false);
  assert.equal(data.observations.filter((o) => model.passes(o, f, { path: true })).length, 6);

  f.path = null;
  f.range = [T0 + 60_000, T0 + 100_000];
  assert.deepEqual(data.observations.filter((o) => model.passes(o, f)).map((o) => o.id), [3, 4]);

  f.range = null;
  f.verdicts = new Set(['out_of_scope']);
  f.text = 'PASTE';
  assert.deepEqual(data.observations.filter((o) => model.passes(o, f)).map((o) => o.id), [6]);
});

test('buckets cover the whole extent and keep every observation', () => {
  const { buckets, step, start, end } = model.buildBuckets(data.observations, data.extent, 10);
  assert.equal(step, 30_000);
  assert.ok(start <= data.extent[0] && end > data.extent[1]);
  assert.equal(buckets.reduce((sum, b) => sum + b.total, 0), 6);
  assert.equal(buckets.reduce((sum, b) => sum + b.out_of_scope, 0), 2);
  assert.equal(buckets[0].in_scope, 2);
});

test('tree aggregates upward, folds single-child folders, and keeps untouched targets', () => {
  const f = model.defaultFilters();
  const roots = model.buildTree(data.observations, model.untouchedTargets(data.calls, f));
  assert.deepEqual(roots.map((r) => r.root), ['project', 'home', 'network', 'command']);

  const project = roots[0];
  assert.equal(project.total, 3);
  assert.equal(project.out, 1);
  assert.deepEqual(project.ops, { read: 2, write: 1, exec: 0, network: 0, delete: 0 });

  const folded = project.children.find((n) => n.name === 'src/pay');
  assert.ok(folded, 'src and src/pay fold into one row');
  assert.equal(folded.rel, 'src/pay');
  const names = folded.children.map((n) => n.name);
  assert.deepEqual(names, ['a.py', 'hooks.py']);
  assert.equal(folded.children[1].expectedOnly, true);
  assert.equal(folded.children[1].total, 0);

  const home = roots[1];
  assert.equal(home.children[0].name, '.ssh/config');
  assert.equal(home.unexplained, 1);
});

test('default expansion opens the way to anything that needs a look', () => {
  const roots = model.buildTree(data.observations);
  const open = model.defaultExpanded(roots);
  assert.ok(open.has('project:') && open.has('home:'));
  const rows = model.flattenTree(roots, open);
  assert.ok(rows.some((r) => r.node.rel === '.env'));
  assert.equal(model.flattenTree(roots, new Set()).length, roots.length);
});

test('call rows: empty calls only appear unfiltered, and trouble can sort first', () => {
  const f = model.defaultFilters();
  assert.deepEqual(model.callRows(data, f).map((r) => r.call.call_id), ['c1', 'c2', 'c3', 'c4']);
  assert.deepEqual(model.callRows(data, f, true).map((r) => r.call.call_id), ['c2', 'c3', 'c1', 'c4']);

  f.verdicts = new Set(['out_of_scope']);
  const rows = model.callRows(data, f);
  assert.deepEqual(rows.map((r) => r.call.call_id), ['c2', 'c3']);
  assert.equal(rows[0].out, 1);
});

test('durations read naturally', () => {
  assert.equal(model.formatDuration(40), '40ms');
  assert.equal(model.formatDuration(4200), '4.2초');
  assert.equal(model.formatDuration(125000), '2분 5초');
  assert.equal(model.formatDuration(null), '');
});

test('durations in English', () => {
  setLang('en');
  try {
    assert.equal(model.formatDuration(40), '40ms');
    assert.equal(model.formatDuration(4200), '4.2 sec');
    assert.equal(model.formatDuration(125000), '2 min 5 sec');
    assert.equal(model.formatDuration(null), '');
  } finally {
    setLang('ko');
  }
});

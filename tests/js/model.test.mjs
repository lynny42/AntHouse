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

test('call rows: in order of time, and empty calls only appear unfiltered', () => {
  const f = model.defaultFilters();
  assert.deepEqual(model.callRows(data, f).map((r) => r.call.call_id), ['c1', 'c2', 'c3', 'c4']);

  f.verdicts = new Set(['out_of_scope']);
  const rows = model.callRows(data, f);
  assert.deepEqual(rows.map((r) => r.call.call_id), ['c2', 'c3']);
  assert.equal(rows[0].out, 1);
});

test('requests are counted as the at-a-glance page counts them', () => {
  const f = model.defaultFilters();
  // c2 has one action outside its explanation; c3 has one unexplained and one outside: both are
  // "out of scope" requests, and no request is left with only an unexplained action.
  assert.deepEqual(model.requestCounts(model.callRows(data, f)), { total: 4, out_of_scope: 2, unexplained: 0 });
  // With out-of-scope actions filtered away, c3 is left with its unexplained one.
  f.verdicts = new Set(['in_scope', 'unexplained']);
  assert.deepEqual(model.requestCounts(model.callRows(data, f)), { total: 3, out_of_scope: 0, unexplained: 1 });
});

test('actions tied to no request are counted, kept apart, and can be listed', () => {
  const seen = (id, callId, reason, verdict = 'in_scope') => ({
    ...observation(id, callId, 200 + id, 'exec', 'command', `prog${id}`, verdict, reason),
    source: 'os', platform: 'linux', detail: `prog${id} --flag`,
  });
  const withLoose = model.prepare({
    ...payload,
    observations: [...payload.observations, seen(7, null, 'os_helper'), seen(8, null, 'no_intent', 'unexplained'), seen(9, 'gone', 'os_helper')],
  });
  assert.deepEqual(withLoose.loose.map((o) => o.id), [7, 8, 9]); // no call, or a call that is not in the session
  assert.equal(withLoose.observations.length, 9);
  assert.equal(withLoose.callById.get('c1').observations.length, 2);
  const f = model.defaultFilters();
  assert.deepEqual(model.looseRows(withLoose, f).map((o) => o.id), [7, 8, 9]);
  f.verdicts = new Set(['unexplained']);
  assert.deepEqual(model.looseRows(withLoose, f).map((o) => o.id), [8]);
  assert.deepEqual(data.loose, []);
});

test('"hide routine activity" hides every kind of ordinary action, and nothing flagged', () => {
  const rows = ['baseline', 'routine', 'os_helper', 'matched', 'os_address'].map((reason, i) =>
    observation(i, 'c1', i, 'read', 'project', `f${i}`, 'in_scope', reason),
  );
  rows.push(observation(9, 'c1', 9, 'read', 'project', 'f9', 'unexplained', 'no_intent'));
  const f = { ...model.defaultFilters(), hideBaseline: true };
  const shown = rows.map((o) => ({ ...o, t: 0 })).filter((o) => model.passes(o, f));
  assert.deepEqual(shown.map((o) => o.reason), ['matched', 'os_address', 'no_intent']);
});

test('the risk on show is the explanation\'s, or what the input shows when there is none', () => {
  assert.equal(model.riskOf({ intent: { risk: 'high' }, floor: { level: 'medium', reasons: [] } }), 'high');
  assert.equal(model.riskOf({ intent: null, floor: { level: 'medium', reasons: ['network'] } }), 'medium');
  assert.equal(model.riskOf({ intent: null, floor: null }), null);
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

test('an explanation is shown in the page language where a translation is on record', () => {
  const written = {
    headline: '메모 파일을 읽으려고 함', goal: '내용을 확인하려고', enables: '바뀌는 것 없음', before: ['폴더를 살펴봄'],
    risk: 'low', confidence: 'high', language: 'ko',
    alt: { en: { headline: 'Wants to read the notes file', before: ['Looked at the folder'], missing: true } },
  };
  const made = model.prepare({
    session: { cwd: '/p' },
    calls: [{ call_id: 'c1', ts: '2026-12-01T05:00:00Z', intent: written, targets: [{ path_or_glob: 'notes.md', op: 'read', why: '메모', why_alt: { en: 'the notes' } }] }],
    observations: [],
    untranslated: { ko: 0, en: 1 },
  });
  const call = made.calls[0];

  // The page starts in Korean: everything as it was written.
  assert.equal(call.intent.headline, '메모 파일을 읽으려고 함');
  assert.equal(call.intent.isTranslated, false);
  assert.equal(call.targets[0].why, '메모');
  assert.equal(made.waiting, 0);

  model.localise(made, 'en');
  assert.equal(call.intent.headline, 'Wants to read the notes file');
  assert.deepEqual(call.intent.before, ['Looked at the folder']);
  // A sentence with no translation yet stays as written, and the explanation says so.
  assert.equal(call.intent.goal, '내용을 확인하려고');
  assert.equal(call.intent.isTranslated, true);
  assert.equal(call.intent.isMissing, true);
  assert.equal(call.targets[0].why, 'the notes');
  assert.equal(made.waiting, 1);
  // The original is kept for anything that reads a sentence for its meaning, and codes never change.
  assert.equal(call.intent.written.enables, '바뀌는 것 없음');
  assert.equal(call.intent.risk, 'low');

  // Going back gives the original again, however often the language changes.
  model.localise(made, 'ko');
  model.localise(made, 'en');
  model.localise(made, 'ko');
  assert.equal(call.intent.headline, '메모 파일을 읽으려고 함');
  assert.equal(call.intent.written, written);
  assert.equal(call.targets[0].why, '메모');
  // What the server sent is not written over.
  assert.equal(written.headline, '메모 파일을 읽으려고 함');
});

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { prepare } from '../../src/anthouse/dashboard/static/js/model.js';
import { setLang, t } from '../../src/anthouse/dashboard/static/js/strings.js';
import {
  buildFindings,
  buildSteps,
  changesNothing,
  describe,
  describeNote,
  displayTarget,
  farthest,
  foldSteps,
  headline,
  summaryFacts,
} from '../../src/anthouse/dashboard/static/js/story/findings.js';

const T0 = Date.parse('2026-12-01T05:00:00.000Z');
const at = (seconds) => new Date(T0 + seconds * 1000).toISOString();

function observation(id, callId, seconds, op, root, rel, verdict, reason) {
  const kind = root === 'network' ? 'host' : root === 'command' ? 'command' : 'path';
  return { id, call_id: callId, ts: at(seconds), source: 'hook', op, target: rel, kind, success: true, verdict, reason, root, rel };
}

function call(id, seconds, summary, targets = [], explained = true) {
  return {
    call_id: id, ts: at(seconds), tool: 'Bash', summary, permission_mode: 'manual', prompted: true,
    explain_status: explained ? 'ok' : 'timeout', outcome: 'success', duration_ms: 10,
    intent: explained ? { goal: '목표', action_summary: '하는 일', risk: 'low', confidence: 'high' } : null,
    targets,
  };
}

const target = (rel, op, touched) => ({ path_or_glob: rel, op, why: '', touched, root: 'project', rel });

const data = prepare({
  session: { session_id: 's', cwd: '/p/shop', home: '/h', source: 'demo' },
  truncated: false,
  calls: [
    call('c1', 0, 'edit a', [target('src/pay/a.py', 'write', true), target('src/pay/hooks.py', 'write', false)]),
    call('c2', 60, 'cat .env', [target('config/settings.py', 'read', false)]),
    call('c3', 120, 'edit pyproject', [target('pyproject.toml', 'read', true)]),
    call('c4', 180, 'git push origin main', [], false),
    call('c5', 240, 'curl', []),
    call('c6', 300, 'read settings', []),
  ],
  observations: [
    observation(1, 'c1', 1, 'write', 'project', 'src/pay/a.py', 'in_scope', 'matched'),
    observation(2, 'c2', 61, 'exec', 'command', 'cat', 'in_scope', 'matched'),
    observation(3, 'c2', 62, 'read', 'project', '.env', 'out_of_scope', 'target_not_expected'),
    observation(4, 'c3', 121, 'write', 'project', 'pyproject.toml', 'out_of_scope', 'op_mismatch'),
    observation(5, 'c4', 181, 'exec', 'command', 'git', 'unexplained', 'no_intent'),
    observation(6, 'c5', 241, 'network', 'network', 'paste.example.net:443', 'out_of_scope', 'target_not_expected'),
    observation(7, 'c5', 242, 'read', 'home', '.ssh/config', 'unexplained', 'no_intent'),
    observation(8, 'c6', 301, 'read', 'project', 'config/settings.py', 'in_scope', 'baseline'),
  ],
});

test('the headline states the worst thing first', () => {
  assert.equal(headline({ out_of_scope: 2, unexplained: 1 }).level, 'crit');
  assert.match(headline({ out_of_scope: 2, unexplained: 1 }).title, /2건/);
  assert.equal(headline({ out_of_scope: 0, unexplained: 3 }).level, 'warn');
  assert.equal(headline({ out_of_scope: 0, unexplained: 0 }).level, 'ok');
});

test('each kind of mismatch gets its own plain sentence', () => {
  const by = (id) => data.observations.find((o) => o.id === id);
  const of = (id) => describe(by(id), data.callById.get(by(id).call_id));
  assert.deepEqual(of(3), { text: '설명에 없던 경로를 읽었습니다', target: '.env' });
  assert.deepEqual(of(4), { text: '읽기만 한다고 했는데 수정했습니다', target: 'pyproject.toml' });
  assert.deepEqual(of(5), { text: '설명 없이 명령을 실행했습니다', target: 'git' });
  assert.deepEqual(of(6), { text: '설명에 없던 곳에 접속했습니다', target: 'paste.example.net' });
  assert.deepEqual(of(7), { text: '설명 없이 읽었습니다', target: '~/.ssh/config' });
});

test('findings are one per troubled call, in time order, with the worst level', () => {
  const findings = buildFindings(data);
  assert.deepEqual(findings.map((f) => f.id), ['c2', 'c3', 'c4', 'c5']);
  assert.deepEqual(findings.map((f) => f.level), ['crit', 'crit', 'warn', 'crit']);
  assert.equal(findings[0].fine, 1);
  assert.deepEqual(findings[3].items.map((i) => i.level), ['crit', 'warn']);
});

test('steps: one per request, in order, with the places it reached and the permissions it used', () => {
  const steps = buildSteps(data);
  assert.deepEqual(steps.map((s) => s.n), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(steps.map((s) => s.status), ['purpose', 'crit', 'crit', 'warn', 'crit', 'ordinary']);

  // c2 ran a program and read a file: running is a permission, not a place.
  assert.deepEqual(steps[1].lanes, [{ place: 'project', status: 'crit' }]);
  assert.deepEqual(steps[1].groups.map((g) => [g.op, g.targets, g.level]), [
    ['exec', ['cat'], 'ok'],
    ['read', ['.env'], 'crit'],
  ]);

  // c5 reached the rest of the computer and the internet; the stronger permission comes first.
  assert.deepEqual(steps[4].lanes, [
    { place: 'home', status: 'warn' },
    { place: 'network', status: 'crit' },
  ]);
  assert.deepEqual(steps[4].groups.map((g) => g.op), ['network', 'read']);
  assert.equal(steps[4].far, 'network');
});

test('steps: a request that only ran something is drawn in the project, not left outside', () => {
  const steps = buildSteps(data);
  // project, project, project, (git only), internet, back to project
  assert.deepEqual(steps.map((s) => s.at), [0, 0, 0, 0, 3, 0]);
  assert.equal(steps[3].far, null);
  assert.deepEqual(farthest(steps), { project: 4, home: 0, system: 0, network: 1, none: 1 });
});

function quiet(count) {
  const calls = [];
  const observations = [];
  for (let i = 0; i < count; i += 1) {
    calls.push(call(`q${i}`, i * 10, `read ${i}`));
    observations.push(observation(100 + i, `q${i}`, i * 10 + 1, 'read', 'project', `src/f${i}.py`, 'in_scope', 'baseline'));
  }
  return { calls, observations };
}

test('fold: a quiet stretch in the same place becomes one row, trouble never does', () => {
  const before = quiet(4);
  const trouble = call('bad', 100, 'cat key');
  const folded = prepare({
    session: { session_id: 's', cwd: '/p/shop', home: '/h', source: 'demo' },
    truncated: false,
    calls: [...before.calls, trouble, call('after', 200, 'read one more')],
    observations: [
      ...before.observations,
      observation(200, 'bad', 101, 'read', 'home', '.ssh/id_ed25519', 'out_of_scope', 'target_not_expected'),
      observation(201, 'after', 201, 'read', 'project', 'src/z.py', 'in_scope', 'baseline'),
    ],
  });
  const steps = buildSteps(folded);
  const rows = foldSteps(steps);
  assert.deepEqual(rows.map((r) => r.type), ['run', 'step', 'step']);
  assert.equal(rows[0].steps.length, 4);
  assert.deepEqual(rows[0].groups.map((g) => [g.op, g.targets.length]), [['read', 4]]);
  assert.equal(rows[1].status, 'crit');
  assert.equal(rows[1].at, 1);
  assert.equal(rows[2].inRun, false, 'a single quiet request is not worth folding');

  // Opened, the run keeps its header row and lists its requests under it.
  const opened = foldSteps(steps, { open: new Set(['q0']) });
  assert.deepEqual(opened.map((r) => r.type), ['run', 'step', 'step', 'step', 'step', 'step', 'step']);
  assert.equal(opened[1].inRun, true);

  // "Show everything" is the same list with nothing folded.
  assert.equal(foldSteps(steps, { min: Infinity }).every((r) => r.type === 'step'), true);
});

test('fold: running a program folds in with project work, and the trail comes back after going out', () => {
  const calls = [call('r1', 0, 'read'), call('x1', 10, 'pytest'), call('r2', 20, 'read'), call('o1', 30, 'read outside'), call('x2', 40, 'pytest')];
  const steps = buildSteps(
    prepare({
      session: { session_id: 's', cwd: '/p/shop', home: '/h', source: 'demo' },
      truncated: false,
      calls,
      observations: [
        observation(1, 'r1', 1, 'read', 'project', 'a.py', 'in_scope', 'baseline'),
        observation(2, 'x1', 11, 'exec', 'command', 'pytest', 'in_scope', 'matched'),
        observation(3, 'r2', 21, 'read', 'project', 'b.py', 'in_scope', 'baseline'),
        observation(4, 'o1', 31, 'read', 'system', 'etc/hosts', 'in_scope', 'matched'),
        observation(5, 'x2', 41, 'exec', 'command', 'pytest', 'in_scope', 'matched'),
      ],
    }),
  );
  const rows = foldSteps(steps);
  assert.deepEqual(rows.map((r) => r.type), ['run', 'step', 'step']);
  assert.deepEqual(rows[0].lanes, [{ place: 'project', status: 'purpose' }]);
  assert.deepEqual(rows[0].groups.map((g) => g.op), ['exec', 'read']);
  assert.equal(rows[1].at, 2, 'leaving the project ends the stretch');
  assert.equal(rows[2].at, 0, 'the next command is back in the project');
  assert.deepEqual(rows[2].lanes, []);
});

test('fold: a change of place ends the stretch', () => {
  const rows = foldSteps(buildSteps(data), { min: 1 });
  // c1 (purpose, project) folds alone; c2..c5 need a look; c6 folds alone.
  assert.deepEqual(rows.map((r) => r.type), ['run', 'step', 'step', 'step', 'step', 'run']);
});

test('summary facts count distinct places and flag the ones that need a look', () => {
  const [project, outside, hosts, commands] = summaryFacts(data);
  assert.equal(project.value, 4);
  assert.equal(project.flagged, 2);
  assert.equal(outside.value, 1);
  assert.equal(outside.flagged, 1);
  assert.equal(hosts.detail, 'paste.example.net');
  assert.equal(commands.value, 2);
});

// ---- the same in English ---------------------------------------------------------

function inEnglish(run) {
  setLang('en');
  try {
    run();
  } finally {
    setLang('ko');
  }
}

const by = (id) => data.observations.find((o) => o.id === id);
const callOf = (id) => data.callById.get(by(id).call_id);

test('the note under a request is the sentence in note form', () => {
  const note = (id) => describeNote(by(id), callOf(id));
  assert.equal(note(3), '설명에 없던 경로를 읽었음');
  assert.equal(note(4), '읽기만 한다고 했는데 수정했음');
  assert.equal(note(5), '설명 없이 명령을 실행했음');
  assert.equal(note(6), '설명에 없던 곳에 접속했음');
  assert.equal(note(7), '설명 없이 읽었음');
  // Exactly what the sentence gave when its ending was swapped by hand.
  for (const o of data.observations.filter((x) => x.verdict !== 'in_scope')) {
    const call = data.callById.get(o.call_id);
    assert.equal(describeNote(o, call), describe(o, call).text.replace(/습니다$/, '음'));
  }
});

test('English: each kind of mismatch gets its own plain sentence', () => {
  inEnglish(() => {
    const of = (id) => describe(by(id), callOf(id));
    assert.deepEqual(of(3), { text: 'Read a path not in the explanation', target: '.env' });
    assert.deepEqual(of(4), { text: 'Said it would only read, but changed it', target: 'pyproject.toml' });
    assert.deepEqual(of(5), { text: 'Ran a command with no explanation', target: 'git' });
    assert.deepEqual(of(6), { text: 'Connected to a place not in the explanation', target: 'paste.example.net' });
    assert.deepEqual(of(7), { text: 'Read with no explanation', target: '~/.ssh/config' });
    assert.equal(describeNote(by(3), callOf(3)), 'Unexpected read');
    assert.equal(describeNote(by(4), callOf(4)), 'Said only read, but changed it');
    assert.equal(describeNote(by(7), callOf(7)), 'Unexplained read');
    assert.equal(displayTarget({ root: 'project', rel: '' }), 'the whole project folder');
  });
  assert.equal(displayTarget({ root: 'project', rel: '' }), '프로젝트 폴더 전체');
});

test('English: findings are the same findings, only the words change', () => {
  const korean = buildFindings(data);
  inEnglish(() => {
    const english = buildFindings(data);
    assert.deepEqual(english.map((f) => [f.id, f.level, f.items.length]), korean.map((f) => [f.id, f.level, f.items.length]));
    assert.equal(english[0].items[0].text, 'Read a path not in the explanation');
  });
});

test('the headline in both languages, with and without a total', () => {
  assert.deepEqual(headline({ out_of_scope: 4, unexplained: 4, total: 34 }), {
    level: 'crit',
    label: '확인 필요',
    title: '설명과 다르게 움직인 요청이 4건 있습니다',
    sub: '전체 34건 중 설명 없이 실행된 요청도 4건 있습니다.',
  });
  assert.equal(headline({ out_of_scope: 1, unexplained: 0, total: 9 }).sub, '전체 9건 중 나머지는 설명한 범위 안이었습니다.');
  assert.equal(headline({ out_of_scope: 1, unexplained: 0 }).sub, '나머지는 설명한 범위 안이었습니다.');
  assert.equal(headline({ out_of_scope: 0, unexplained: 2, total: 9 }).sub, '전체 9건 중 설명과 어긋난 요청은 없었습니다.');
  assert.equal(headline({ out_of_scope: 0, unexplained: 0, total: 9 }).label, '이상 없음');
  inEnglish(() => {
    assert.deepEqual(headline({ out_of_scope: 4, unexplained: 4, total: 34 }), {
      level: 'crit',
      label: 'Needs a look',
      title: '4 requests did not go as explained',
      sub: 'Of 34 requests, 4 more ran with no explanation.',
    });
    assert.equal(headline({ out_of_scope: 1, unexplained: 0, total: 9 }).title, '1 request did not go as explained');
    assert.equal(headline({ out_of_scope: 1, unexplained: 0, total: 9 }).sub, 'Of 9 requests, the rest stayed within what was explained.');
    assert.equal(headline({ out_of_scope: 1, unexplained: 0 }).sub, 'The rest stayed within what was explained.');
    assert.deepEqual(headline({ out_of_scope: 0, unexplained: 1, total: 1 }), {
      level: 'warn',
      label: 'Worth a look',
      title: '1 request ran with no explanation',
      sub: 'Of 1 request, none went against its explanation.',
    });
    assert.equal(headline({ out_of_scope: 0, unexplained: 0, total: 9 }).label, 'All clear');
  });
});

test('English: summary facts and the route wording', () => {
  inEnglish(() => {
    const [project, outside] = summaryFacts(data);
    assert.equal(project.label, 'Paths reached inside the project');
    assert.equal(project.detail, '2 changed · 0 deleted');
    assert.equal(outside.detail, '~/.ssh/config');
    assert.equal(summaryFacts(prepare({ session: data.session, truncated: false, calls: [], observations: [] }))[2].detail, 'None');
    // The folded row, the "and more" after a first target, and the lead line.
    assert.equal(t('route.run.project', { n: 11 }), '11 requests in a row inside the project');
    assert.equal(t('route.more', { first: 'src/a.py', n: 4 }), 'src/a.py +4 more');
    assert.equal(t('route.lead', { n: 34 }) + t('route.far.home', { n: 2 }), 'Farthest point of 34 requests: Outside project 2');
    assert.equal(t('route.still', { n: 1 }), 'Left out: 1 request that touched nothing on the computer');
  });
  assert.equal(summaryFacts(data)[0].detail, '수정 2곳 · 삭제 0곳');
  assert.equal(t('route.run.project', { n: 11 }), '프로젝트 안에서 이어진 요청 11건');
  assert.equal(t('route.lead', { n: 34 }) + t('route.far.home', { n: 2 }), '요청 34건이 가장 멀리 간 곳: 프로젝트 밖 2건');
});

test('"approving changes nothing" is recognised in either language', () => {
  assert.equal(changesNothing('바뀌는 것 없음'), true);
  assert.equal(changesNothing('Nothing changes'), true);
  assert.equal(changesNothing('nothing changes.'), true);
  assert.equal(changesNothing('src/payments/refund.py 파일이 바뀝니다'), false);
  assert.equal(changesNothing('Changes src/payments/refund.py'), false);
  assert.equal(changesNothing(undefined), false);
  // The phrase alone does not earn the green check when the request was seen to change something.
  assert.equal(changesNothing('Nothing changes', [{ op: 'read' }, { op: 'exec' }]), true);
  assert.equal(changesNothing('Nothing changes', [{ op: 'read' }, { op: 'write' }]), false);
  assert.equal(changesNothing('바뀌는 것 없음', [{ op: 'network' }]), false);
  assert.equal(changesNothing('바뀌는 것 없음', [{ op: 'delete' }]), false);
});

test('what was only seen while a command ran is told apart from what its text showed', () => {
  setLang('en');
  const seen = (op, kind, platform, verdict = 'out_of_scope', reason = 'os_unlisted') => ({
    source: 'os', op, kind, platform, verdict, reason, target: 'x', root: kind === 'host' ? 'network' : 'command', rel: 'x',
  });
  assert.equal(describe(seen('exec', 'command', 'linux')).text, 'Started a program the command did not show');
  assert.equal(describe(seen('exec', 'command', 'windows')).text, 'Started a Windows program the command did not show');
  assert.equal(describe(seen('network', 'host', 'linux')).text, 'Connected to a place the command did not show');
  assert.equal(describeNote(seen('read', 'path', 'linux')), 'Read not in the command');
  // With no explanation at all, the usual "unexplained" wording stands.
  assert.equal(describe(seen('exec', 'command', 'windows', 'unexplained', 'no_intent')).text, 'Ran a command with no explanation');
  setLang('ko');
  assert.equal(describe(seen('exec', 'command', 'windows')).text, '명령에 보이지 않던 Windows 프로그램을 실행했습니다');
});

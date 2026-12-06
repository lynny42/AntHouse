// At-a-glance view. One screen, nothing to scroll but the list: requests on
// the left, the one picked there on the right, said the way the side panel
// says it (what was asked in plain words, where it sits in the job, and what
// was said against what was done).

import { AuthError, get, takeToken } from '../api.js';
import * as model from '../model.js';
import { explainLabel, getLang, languageNote, locale, num, opLabel, t } from '../strings.js';
import { initLang } from '../lang.js';
import { el } from '../dom.js';
import { buildFindings, buildSteps, changesNothing, describe, describeNote, displayTarget, farthest, foldSteps, headline } from './findings.js';
import { icon } from './icons.js';
import { createRoute } from './route.js';
import { createTerritory, permissionSummary } from './territory.js';

const $ = (id) => document.getElementById(id);
const MAX_ACTS = 10;

const state = {
  sessions: [],
  notice: null, // dictionary key of the notice on show
  data: null,
  findings: [],
  levels: new Map(), // call id -> 'crit' | 'warn'
  steps: [], // one per request, in order
  runs: new Set(), // folded stretches the reader opened
  unfold: false, // show every request on its own row
  picked: null, // call id
  onlyFlagged: true,
  tab: 'tree',
  perm: null, // one permission to look at, or null for all
  path: null, // a place picked on the map: { root, rel }
  expanded: null,
};

// The language comes first: everything below is drawn in it.
initLang(relabel);

const routeView = createRoute($('hops'), {
  onPick: (callId) => pick(callId),
  onToggle: (id) => {
    if (state.runs.has(id)) state.runs.delete(id);
    else state.runs.add(id);
    render();
  },
});
const territory = createTerritory($('places'), {
  onPick: (path) => {
    state.path = path;
    if (path) state.onlyFlagged = false;
    render();
  },
  onToggle: (id) => {
    if (state.expanded.has(id)) state.expanded.delete(id);
    else state.expanded.add(id);
    render();
  },
});

function notice(key, vars = {}) {
  state.notice = key ?? null;
  $('notice').textContent = key ? t(key, vars) : '';
  $('notice').hidden = !key;
}

function titleOf(call) {
  // Older records have an explanation without the one-line headline.
  return call.intent?.headline || call.intent?.action_summary || call.summary || call.tool;
}

function shortPath(text) {
  const { cwd, home } = state.data.session;
  if (text === cwd) return t('target.project');
  if (text.startsWith(`${cwd}/`)) return text.slice(cwd.length + 1);
  if (text.startsWith(`${home}/`)) return `~/${text.slice(home.length + 1)}`;
  return text;
}

function pick(callId) {
  state.picked = callId;
  state.tab = 'detail';
  // Picking a request that the list is not showing switches the list to all.
  if (state.onlyFlagged && !state.levels.has(callId)) state.onlyFlagged = false;
  render();
  document.querySelector(`[data-call="${CSS.escape(callId)}"]`)?.scrollIntoView({ block: 'nearest' });
}

// ---- the one-line verdict -------------------------------------------------------

function renderSummary() {
  const { data, findings } = state;
  const h = headline({
    out_of_scope: findings.filter((f) => f.level === 'crit').length,
    unexplained: findings.filter((f) => f.level === 'warn').length,
    total: data.calls.length,
  });
  const folder = data.session.cwd.split('/').filter(Boolean).pop() ?? data.session.cwd;
  $('summary').replaceChildren(
    el('span', { class: `pill is-${h.level}`, text: h.label }),
    el('h1', { class: 'summary-title', text: h.title }),
    el('span', { class: 'summary-sub', text: h.sub }),
    el('span', {
      class: 'summary-meta',
      text: `${folder} · ${new Date(data.extent[0]).toLocaleString(locale())} · ${model.formatDuration(data.extent[1] - data.extent[0])}`,
    }),
  );
}

// ---- the list ---------------------------------------------------------------------

// A permission tile or a place on the map narrows both the list and the route.
function isNarrowed() {
  return state.perm !== null || state.path !== null;
}

function touches(call) {
  return call.observations.some(
    (o) => (!state.perm || o.op === state.perm) && (!state.path || model.underPath(o, state.path)),
  );
}

function rowWhy(call, finding) {
  if (!finding) return call.intent?.goal ?? '';
  const first = finding.items[0];
  const vars = { text: describeNote(first.obs, call), target: shortPath(first.target), n: finding.items.length - 1 };
  return finding.items.length > 1 ? t('list.why.more', vars) : t('list.why', vars);
}

function rootLabels() {
  const { cwd } = state.data.session;
  return {
    project: t('map.root.project', { folder: cwd.split('/').filter(Boolean).pop() ?? cwd }),
    home: t('map.root.home'),
    system: t('map.root.system'),
    network: t('map.root.network'),
    command: t('map.root.command'),
  };
}

function renderList() {
  const { data, findings, levels } = state;
  const byId = new Map(findings.map((f) => [f.id, f]));
  const narrowed = isNarrowed();
  const pool = narrowed ? data.calls.filter(touches) : data.calls;
  const calls = state.onlyFlagged ? pool.filter((c) => levels.has(c.call_id)) : pool;
  $('scope-note').hidden = !narrowed;
  // The place picked on the map is named the way the map names it.
  const place = state.path ? state.path.rel || rootLabels()[state.path.root] : null;
  $('scope-note').textContent = narrowed
    ? t('list.scope', { what: [place, state.perm ? opLabel(state.perm) : null].filter(Boolean).join(' · '), n: pool.length })
    : '';
  $('n-flagged').textContent = num(findings.length);
  $('n-all').textContent = num(data.calls.length);
  $('only-flagged').setAttribute('aria-pressed', String(state.onlyFlagged));
  $('show-all').setAttribute('aria-pressed', String(!state.onlyFlagged));

  if (calls.length === 0) {
    $('list').replaceChildren(
      el('li', { class: 'empty', text: state.onlyFlagged ? t('list.empty.flagged') : t('list.empty.all') }),
    );
    return;
  }
  $('list').replaceChildren(
    ...calls.map((call) => {
      const level = levels.get(call.call_id) ?? 'ok';
      return el('li', {}, [
        el(
          'button',
          {
            type: 'button',
            class: 'row',
            'data-call': call.call_id,
            'aria-pressed': String(state.picked === call.call_id),
            on: { click: () => pick(call.call_id) },
          },
          [
            el('span', { class: `dot is-${level}`, 'aria-label': t(`flag.${level}`) }),
            el('span', { class: call.intent ? 'row-title' : 'row-title is-plain', text: titleOf(call) }),
            el('span', { class: 'row-time', text: model.formatClock(call.t) }),
            el('span', { class: `row-why is-${level}`, text: rowWhy(call, byId.get(call.call_id)) }),
          ],
        ),
      ]);
    }),
  );
}

// ---- one request ------------------------------------------------------------------

function step(kind, tag, text) {
  return el('li', { class: `step is-${kind}` }, [
    el('span', { class: 'mark' }, kind === 'done' ? icon('check', 11) : []),
    el('div', { class: 'step-body' }, [
      tag && el('div', { class: 'step-tag', text: tag }),
      el('div', { class: 'step-text', text }),
    ]),
  ]);
}

function flowBlock(call) {
  const intent = call.intent;
  if (!intent) {
    return el('div', {}, [
      el('div', { class: 'cap', text: t('flow.cap') }),
      el('p', { class: 'note', text: explainLabel(call.explain_status) }),
    ]);
  }
  // Whether approving changes nothing is read from the sentence as it was written, not from a translation.
  const nothing = changesNothing((intent.written ?? intent).enables, call.observations);
  const note = languageNote(intent);
  return el('div', {}, [
    el('div', { class: 'cap', text: t('flow.cap') }),
    note && el('p', { class: 'lang-note', text: note.text, title: note.title || null }),
    el('ol', { class: 'flow' }, [
      intent.task && step('goal', t('flow.goal'), intent.task),
      ...(intent.before ?? []).map((text) => step('done', '', text)),
      step('now', t('flow.now'), intent.goal),
      intent.future_use && step('next', t('flow.next'), intent.future_use),
    ]),
    intent.enables &&
      el('div', { class: 'block' }, [
        el('div', { class: 'cap', text: t('flow.enables') }),
        el('div', { class: nothing ? 'box is-nothing' : 'box' }, [
          el('span', { class: 'box-icon' }, icon(nothing ? 'check' : 'file', 16)),
          el('span', { class: 'box-text', text: intent.enables }),
        ]),
      ]),
  ]);
}

function actsBlock(call) {
  // Each distinct thing once, the ones that need a look first.
  const seen = new Set();
  const acts = [];
  for (const o of call.observations) {
    const key = `${o.op}|${o.target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    acts.push(o);
  }
  const rank = (o) => (o.verdict === 'out_of_scope' ? 0 : o.verdict === 'unexplained' ? 1 : 2);
  acts.sort((a, b) => rank(a) - rank(b));
  const untouched = call.targets.filter((t) => !t.touched && t.op !== 'exec');

  return el('div', {}, [
    el('div', { class: 'cap', text: t('acts.cap') }),
    acts.length === 0
      ? el('p', { class: 'note', text: t('acts.none') })
      : el(
          'ul',
          { class: 'acts' },
          acts.slice(0, MAX_ACTS).map((o) => {
            const level = o.verdict === 'out_of_scope' ? 'crit' : o.verdict === 'unexplained' ? 'warn' : 'ok';
            return el('li', { class: `act is-${level}` }, [
              icon(level === 'crit' ? 'alert' : level === 'warn' ? 'question' : 'check', 16),
              el('div', { class: 'act-what', title: o.target }, [
                document.createTextNode(opLabel(o.op)),
                el('code', { text: shortPath(displayTarget(o) === o.rel && o.root === 'project' ? o.target : displayTarget(o)) }),
                o.source === 'os' && el('span', { class: 'act-tag', title: t('acts.os.title'), text: t('acts.os') }),
                o.platform === 'windows' && el('span', { class: 'act-tag is-windows', text: t('acts.windows') }),
              ]),
              level !== 'ok' && el('div', { class: 'act-why', text: describe(o, call).text }),
              // What the started program was told to do (secrets already masked when stored).
              level !== 'ok' && o.detail && o.detail !== o.target && el('code', { class: 'act-args', text: o.detail, title: o.detail }),
            ]);
          }),
        ),
    acts.length > MAX_ACTS && el('p', { class: 'note', text: t('acts.rest', { n: acts.length - MAX_ACTS }) }),
    untouched.length > 0 &&
      el('div', { class: 'block' }, [
        el('div', { class: 'cap', text: t('acts.untouched') }),
        el(
          'div',
          { class: 'chips' },
          untouched.slice(0, 6).map((t) => el('span', { class: 'chip', text: shortPath(t.path_or_glob), title: t.path_or_glob })),
        ),
      ]),
  ]);
}

function renderDetail() {
  const call = state.picked ? state.data.callById.get(state.picked) : null;
  if (!call) {
    $('detail').replaceChildren(el('p', { class: 'empty', text: t('detail.empty') }));
    return;
  }
  const level = state.levels.get(call.call_id) ?? 'ok';
  $('detail').replaceChildren(
    el('div', { class: 'detail-head' }, [
      el('span', { class: `pill is-${level === 'ok' ? 'calm' : level}`, text: t(`flag.${level}`) }),
      el('span', { text: `${model.formatClock(call.t)} · ${call.tool}` }),
      call.outcome === 'failure' && el('span', { text: t('detail.failed') }),
    ]),
    el('div', { class: 'hero' }, [
      el('div', { class: 'hero-label', text: t('detail.request') }),
      el('h2', { class: 'hero-title', text: titleOf(call) }),
      el('code', { class: 'code', text: `${call.tool} · ${call.summary}`, title: call.summary }),
    ]),
    el('div', { class: 'cols' }, [flowBlock(call), actsBlock(call)]),
  );
}

// ---- permissions, purpose, and the map of the computer ---------------------------

function renderPerms() {
  $('perms').replaceChildren(
    ...permissionSummary(state.data.observations).map((p) =>
      el(
        'button',
        {
          type: 'button',
          class: p.beyond > 0 ? 'perm is-beyond' : 'perm',
          'aria-pressed': String(state.perm === p.op),
          disabled: p.places === 0,
          on: {
            click: () => {
              state.perm = state.perm === p.op ? null : p.op;
              if (state.tab === 'detail') state.tab = 'tree';
              render();
            },
          },
        },
        [
          el('span', { class: `perm-name cell-${p.op}`, text: opLabel(p.op) }),
          el('span', { class: 'perm-count', text: t('perm.places', { n: p.places }) }),
          el('span', { class: 'perm-beyond', text: p.beyond > 0 ? t('perm.beyond', { n: p.beyond }) : '' }),
        ],
      ),
    ),
  );
  const task = [...state.data.calls].reverse().find((c) => c.intent?.task)?.intent.task;
  $('purpose').textContent = task ?? t('purpose.none');
}

function renderTree() {
  const { data } = state;
  const obs = state.perm ? data.observations.filter((o) => o.op === state.perm) : data.observations;
  const roots = model.buildTree(obs);
  if (!state.expanded) state.expanded = model.defaultExpanded(roots);
  territory.render({ roots, expanded: state.expanded, picked: state.path, rootLabel: rootLabels() });
}

// ---- the order it moved in --------------------------------------------------------

function renderRoute() {
  // A request that touched nothing on the computer has nowhere to be on a route.
  const pool = isNarrowed() ? state.steps.filter((s) => touches(s.call)) : state.steps;
  const steps = pool.filter((s) => s.groups.length > 0);
  const still = pool.length - steps.length;
  const far = farthest(steps);
  const part = (place, count, out) => el('span', { class: out && count > 0 ? 'far is-out' : 'far', text: t(`route.far.${place}`, { n: count }) });
  const sep = () => el('span', { class: 'sep', text: '·' });
  $('route-lead').replaceChildren(
    ...[
      document.createTextNode(t('route.lead', { n: steps.length })),
      part('project', far.project + far.none, false),
      sep(),
      part('home', far.home, true),
      sep(),
      part('system', far.system, true),
      sep(),
      part('network', far.network, true),
      still > 0 && el('span', { class: 'still', text: t('route.still', { n: still }) }),
    ].filter(Boolean),
  );
  $('unfold').setAttribute('aria-pressed', String(state.unfold));
  routeView.render({
    rows: foldSteps(steps, { open: state.runs, min: state.unfold ? Infinity : 3 }),
    picked: state.picked,
    laneLabel: { project: t('lane.project'), home: t('lane.home'), system: t('lane.system'), network: t('lane.network') },
  });
}

// ---- render -----------------------------------------------------------------------

function render() {
  if (!state.data) return;
  $('tab-tree').setAttribute('aria-selected', String(state.tab === 'tree'));
  $('tree').hidden = state.tab !== 'tree';
  renderPerms();
  $('tab-detail').setAttribute('aria-selected', String(state.tab === 'detail'));
  $('tab-route').setAttribute('aria-selected', String(state.tab === 'route'));
  $('detail').hidden = state.tab !== 'detail';
  $('route').hidden = state.tab !== 'route';
  renderList();
  if (state.tab === 'tree') renderTree();
  else if (state.tab === 'detail') renderDetail();
  else renderRoute();
}

// ---- data -------------------------------------------------------------------------

// Findings and steps carry wording, so they are made again when the language changes.
function derive() {
  state.findings = buildFindings(state.data);
  state.levels = new Map(state.findings.map((f) => [f.id, f.level]));
  state.steps = buildSteps(state.data);
}

async function loadSession(sessionId) {
  const payload = await get(`/api/sessions/${encodeURIComponent(sessionId)}/events`);
  state.data = model.prepare(payload);
  derive();
  state.runs = new Set();
  state.unfold = false;
  state.onlyFlagged = state.findings.length > 0;
  state.picked = state.findings[0]?.id ?? state.data.calls.at(-1)?.call_id ?? null;
  state.perm = null;
  state.path = null;
  state.expanded = null;
  state.tab = 'tree';
  sessionNotice();
  renderSummary();
  render();
}

function sessionLabel(s) {
  const folder = s.cwd.split('/').filter(Boolean).pop() ?? s.cwd;
  return `${new Date(s.started_at).toLocaleString(locale())} · ${folder}`;
}

function renderSessions() {
  const select = $('session-select');
  const chosen = select.value;
  select.replaceChildren(...state.sessions.map((s) => el('option', { value: s.session_id, text: sessionLabel(s) })));
  if (chosen) select.value = chosen;
}

// The language changed: say everything again, keeping what is being looked at.
// What the page says about the session on show: one thing, the weightiest first.
const SESSION_NOTICES = new Set(['notice.truncated.story', 'notice.demo', 'notice.untranslated']);

function sessionNotice() {
  const { data } = state;
  if (data.truncated) notice('notice.truncated.story');
  else if (data.session.source === 'demo') notice('notice.demo');
  else if (data.waiting > 0) {
    notice('notice.untranslated', { n: num(data.waiting), from: t(`lang.name.${getLang() === 'ko' ? 'en' : 'ko'}`) });
  } else notice(null);
}

function relabel() {
  renderSessions();
  // Explanations are shown in the page's language where a translation is on record.
  if (state.data) model.localise(state.data);
  if (state.data && (state.notice === null || SESSION_NOTICES.has(state.notice))) sessionNotice();
  else notice(state.notice);
  if (!state.data) return;
  derive();
  renderSummary();
  render();
}

async function start() {
  if (!takeToken()) {
    notice('notice.noToken');
    return;
  }
  try {
    const { sessions } = await get('/api/sessions');
    if (sessions.length === 0) {
      notice('notice.noSessions');
      return;
    }
    state.sessions = sessions;
    renderSessions();
    // A link from the side panel names the session, and the request to show first.
    const wanted = new URLSearchParams(window.location.search);
    const session = sessions.find((s) => s.session_id === wanted.get('session')) ?? sessions[0];
    $('session-select').value = session.session_id;
    await loadSession(session.session_id);
    const call = wanted.get('call');
    if (call && state.data.callById.has(call)) pick(call);
    // A link can also name the view to open on: ?tab=route
    const tab = wanted.get('tab');
    if (['tree', 'route', 'detail'].includes(tab)) {
      state.tab = tab;
      render();
    }
  } catch (error) {
    console.error(error); // the page says it plainly; the console keeps the detail
    notice(error instanceof AuthError ? 'notice.badToken' : 'notice.loadFailed');
  }
}

$('session-select').addEventListener('change', (event) => {
  loadSession(event.target.value).catch(() => notice('notice.sessionFailed'));
});
$('only-flagged').addEventListener('click', () => {
  state.onlyFlagged = true;
  render();
});
$('show-all').addEventListener('click', () => {
  state.onlyFlagged = false;
  render();
});
$('tab-tree').addEventListener('click', () => {
  state.tab = 'tree';
  render();
});
$('tab-detail').addEventListener('click', () => {
  state.tab = 'detail';
  render();
});
$('tab-route').addEventListener('click', () => {
  state.tab = 'route';
  render();
  if (state.picked) routeView.reveal(state.picked);
});
$('unfold').addEventListener('click', () => {
  state.unfold = !state.unfold;
  render();
});
// The trail is drawn to the lane width, which changes with the window.
window.addEventListener('resize', () => {
  if (state.tab === 'route') render();
});
// Up and down move through the list, as in any list of messages.
document.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  if (['SELECT', 'INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
  const ids = [...document.querySelectorAll('#list [data-call]')].map((node) => node.dataset.call);
  const at = ids.indexOf(state.picked);
  const next = ids[at + (event.key === 'ArrowDown' ? 1 : -1)];
  if (next) {
    event.preventDefault();
    pick(next);
  }
});

start();

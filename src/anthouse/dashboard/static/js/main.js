import { AuthError, get, takeToken } from './api.js';
import * as model from './model.js';
import { locale, num, opLabel, t, verdictLabel } from './strings.js';
import { initLang } from './lang.js';
import { createTooltip, el, opChip, verdictKey } from './dom.js';
import { createHistogram } from './views/histogram.js';
import { createTree } from './views/tree.js';
import { createCallList } from './views/list.js';
import { createDetail } from './views/detail.js';

const $ = (id) => document.getElementById(id);

const state = {
  sessions: [],
  notice: null, // dictionary key of the notice on show
  data: null,
  filters: model.defaultFilters(),
  selectedCall: null,
  poiFirst: false,
  expanded: null, // null = follow the default for the current view
  expandedByUser: false,
};

// The language comes first: everything below is drawn in it.
initLang(relabel);

const tooltip = createTooltip($('tooltip'));
const callCache = new Map();

function notice(key) {
  state.notice = key ?? null;
  $('notice').textContent = key ? t(key) : '';
  $('notice').hidden = !key;
}

function setFilters(patch) {
  state.filters = { ...state.filters, ...patch };
  if (!state.expandedByUser) state.expanded = null;
  render();
}

function selectCall(callId) {
  state.selectedCall = callId;
  render();
}

const histogram = createHistogram($('histogram'), $('histogram-legend'), {
  tooltip,
  onRange: (range) => setFilters({ range }),
});

const tree = createTree($('tree'), {
  onSelectPath: (path) => setFilters({ path }),
  onToggle: (id) => {
    if (state.expanded.has(id)) state.expanded.delete(id);
    else state.expanded.add(id);
    state.expandedByUser = true;
    render();
  },
});

const list = createCallList($('panel-list'), { onSelectCall: selectCall });

const detail = createDetail($('detail'), {
  onClose: () => selectCall(null),
  loadCall: (id) => {
    if (!callCache.has(id)) callCache.set(id, get(`/api/calls/${encodeURIComponent(id)}`));
    return callCache.get(id);
  },
});

// ---- filter chips -----------------------------------------------------------

function toggled(set, value) {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
}

function buildChips() {
  $('filter-verdicts').replaceChildren(
    ...[...model.VERDICTS].reverse().map((verdict) =>
      el(
        'button',
        {
          type: 'button',
          class: 'chip',
          'data-verdict': verdict,
          on: { click: () => setFilters({ verdicts: toggled(state.filters.verdicts, verdict) }) },
        },
        [verdictKey(verdict), el('span', { text: verdictLabel(verdict) })],
      ),
    ),
  );
  $('filter-ops').replaceChildren(
    ...model.OPS.map((op) =>
      el(
        'button',
        {
          type: 'button',
          class: 'chip',
          'data-op': op,
          on: { click: () => setFilters({ ops: toggled(state.filters.ops, op) }) },
        },
        [opChip(op), el('span', { text: opLabel(op) })],
      ),
    ),
  );
}

function syncControls() {
  const f = state.filters;
  for (const chip of $('filter-verdicts').children) {
    chip.setAttribute('aria-pressed', String(f.verdicts.has(chip.dataset.verdict)));
  }
  for (const chip of $('filter-ops').children) {
    chip.setAttribute('aria-pressed', String(f.ops.has(chip.dataset.op)));
  }
  $('hide-baseline').checked = f.hideBaseline;
  if ($('filter-text').value !== f.text) $('filter-text').value = f.text;
  $('clear-range').hidden = !f.range;
  $('clear-path').hidden = !f.path;
  $('reset-filters').hidden = !(model.isNarrowed(f) || f.range);
}

// ---- tiles --------------------------------------------------------------------

function tile(label, value, key, note) {
  return el('div', { class: 'tile' }, [
    el('div', { class: 'tile-label' }, [key ? verdictKey(key) : null, el('span', { text: label })]),
    el('div', { class: 'tile-value', text: num(value) }),
    el('div', { class: 'tile-note', text: note }),
  ]);
}

function renderTiles(callCount, counts) {
  const scope = model.isNarrowed(state.filters) || state.filters.range ? t('an.tile.scope.filtered') : t('an.tile.scope.all');
  $('tiles').replaceChildren(
    tile(t('an.tile.calls'), callCount, null, scope),
    tile(t('an.tile.actions'), counts.total, null, scope),
    tile(verdictLabel('out_of_scope'), counts.out_of_scope, 'out_of_scope', t('an.tile.out')),
    tile(verdictLabel('unexplained'), counts.unexplained, 'unexplained', t('an.tile.unexplained')),
  );
}

// ---- render -------------------------------------------------------------------

function render() {
  const { data, filters: f } = state;
  if (!data) return;

  const visible = data.observations.filter((o) => model.passes(o, f));
  const forHistogram = data.observations.filter((o) => model.passes(o, f, { range: true }));
  const forTree = data.observations.filter((o) => model.passes(o, f, { path: true }));
  // "Expected but never touched" only makes sense when no kind or verdict is filtered out.
  const showUntouched = f.ops.size === model.OPS.length && f.verdicts.size === model.VERDICTS.length;
  const untouched = showUntouched ? model.untouchedTargets(data.calls, f) : [];

  const roots = model.buildTree(forTree, untouched);
  if (!state.expanded) state.expanded = model.defaultExpanded(roots);
  const rows = model.callRows(data, f, state.poiFirst);
  const selected = state.selectedCall ? data.callById.get(state.selectedCall) ?? null : null;

  renderTiles(rows.length, model.countVerdicts(visible));
  histogram.render({ observations: forHistogram, extent: data.extent, range: f.range });
  tree.render({ roots, expanded: state.expanded, selected: f.path });
  list.render({ rows, selectedId: state.selectedCall });
  $('workspace').classList.toggle('has-detail', selected !== null);
  detail.render(selected);
  syncControls();
}

// ---- data ---------------------------------------------------------------------

async function loadSession(sessionId) {
  const payload = await get(`/api/sessions/${encodeURIComponent(sessionId)}/events`);
  state.data = model.prepare(payload);
  state.filters = model.defaultFilters();
  state.selectedCall = null;
  state.expanded = null;
  state.expandedByUser = false;
  callCache.clear();
  $('session-meta').textContent = state.data.session.cwd;
  notice(state.data.truncated ? 'notice.truncated.analyst' : state.data.session.source === 'demo' ? 'notice.demo' : null);
  render();
}

function sessionLabel(s) {
  const started = new Date(s.started_at).toLocaleString(locale());
  const folder = s.cwd.split('/').filter(Boolean).pop() ?? s.cwd;
  const flags = [
    s.out_of_scope > 0 ? `${verdictLabel('out_of_scope')} ${s.out_of_scope}` : null,
    s.unexplained > 0 ? `${verdictLabel('unexplained')} ${s.unexplained}` : null,
  ].filter(Boolean);
  return [started, folder, ...flags].join(' · ');
}

function renderSessions() {
  const select = $('session-select');
  const chosen = select.value;
  select.replaceChildren(...state.sessions.map((s) => el('option', { value: s.session_id, text: sessionLabel(s) })));
  if (chosen) select.value = chosen;
}

// The language changed: say everything again, keeping the filters and the open call.
function relabel() {
  buildChips();
  renderSessions();
  notice(state.notice);
  render();
}

async function start() {
  buildChips();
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
    // A link from elsewhere may name the session, and the call to open.
    const wanted = new URLSearchParams(window.location.search);
    const session = sessions.find((s) => s.session_id === wanted.get('session')) ?? sessions[0];
    $('session-select').value = session.session_id;
    await loadSession(session.session_id);
    const call = wanted.get('call');
    if (call && state.data.callById.has(call)) selectCall(call);
  } catch (error) {
    notice(error instanceof AuthError ? 'notice.badToken' : 'notice.loadFailed');
  }
}

$('session-select').addEventListener('change', (event) => {
  loadSession(event.target.value).catch(() => notice('notice.sessionFailed'));
});
$('hide-baseline').addEventListener('change', (event) => setFilters({ hideBaseline: event.target.checked }));
$('filter-text').addEventListener('input', (event) => setFilters({ text: event.target.value.trim() }));
$('clear-range').addEventListener('click', () => setFilters({ range: null }));
$('clear-path').addEventListener('click', () => setFilters({ path: null }));
$('reset-filters').addEventListener('click', () => {
  state.filters = model.defaultFilters();
  state.expanded = null;
  state.expandedByUser = false;
  render();
});
$('poi-first').addEventListener('change', (event) => {
  state.poiFirst = event.target.checked;
  render();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && state.selectedCall) selectCall(null);
});

start();

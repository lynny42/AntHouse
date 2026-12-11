// Turns audit rows into plain sentences for the story view. Pure: no DOM.
//
// The sentences live in strings.js, one set per language. The Korean ones are
// built so that no particle ever follows a variable (a path or host), which
// keeps them grammatical for any value.

import { t } from '../strings.js';

export function displayTarget(o) {
  if (o.root === 'project') return o.rel || t('target.projectAll');
  if (o.root === 'home') return o.rel ? `~/${o.rel}` : '~';
  if (o.root === 'system') return `/${o.rel}`;
  if (o.root === 'network') return o.rel.replace(/:443$/, '');
  return o.rel;
}

// `form` is "find" for the full sentence or "note" for the note form.
function say(form, o, call) {
  if (o.verdict === 'unexplained') {
    if (o.kind === 'command') return t(`${form}.unexplained.command`);
    if (o.kind === 'host') return t(`${form}.unexplained.host`);
    return t(`${form}.unexplained.${o.op}`);
  }
  if (o.reason === 'op_mismatch') {
    const said = call?.targets.find((target) => target.touched && target.op !== 'exec' && target.op !== 'network')?.op ?? 'read';
    return t(`${form}.mismatch`, { only: t(`find.only.${said}`), did: t(`${form}.did.${o.op}`) });
  }
  if (o.reason === 'os_unlisted') {
    // Seen at OS level: the command's text did not show it either.
    if (o.kind === 'command') return t(`${form}.hidden.${o.platform === 'windows' ? 'windows' : 'command'}`);
    if (o.kind === 'host') return t(`${form}.hidden.host`);
    return t(`${form}.hidden.${o.op}`);
  }
  if (o.kind === 'host') return t(`${form}.unexpected.host`);
  if (o.kind === 'command') return t(`${form}.unexpected.command`);
  return t(`${form}.unexpected.${o.op}`);
}

export function describe(o, call) {
  return { text: say('find', o, call), target: displayTarget(o) };
}

// The same thing in note form, for one line under a request in the list.
export function describeNote(o, call) {
  return say('note', o, call);
}

// An explanation says approving changes nothing with a fixed phrase, in the
// language it was written in. The phrase is the explainer's word, so it only
// counts while what the request was seen to do agrees: no write, delete or
// connection among its actions.
const CHANGES = new Set(['write', 'delete', 'network']);
export function changesNothing(enables, observations = []) {
  return /바뀌는 것 없음|nothing changes/i.test(enables ?? '') && !observations.some((o) => CHANGES.has(o.op));
}

// One finding per call that did something outside its explanation.
export function buildFindings(data) {
  const findings = [];
  for (const call of data.calls) {
    const flagged = call.observations.filter((o) => o.verdict !== 'in_scope');
    if (flagged.length === 0) continue;
    const level = flagged.some((o) => o.verdict === 'out_of_scope') ? 'crit' : 'warn';
    // The same thing said twice is said once.
    const said = new Set();
    const items = [];
    for (const o of flagged) {
      const item = { ...describe(o, call), level: o.verdict === 'out_of_scope' ? 'crit' : 'warn', obs: o };
      const key = `${item.text}|${item.target}`;
      if (said.has(key)) continue;
      said.add(key);
      items.push(item);
    }
    findings.push({
      id: call.call_id,
      call,
      t: call.t,
      level,
      items,
      fine: call.observations.length - flagged.length,
    });
  }
  return findings;
}

// `counts` are requests (tool calls), not single actions: one request that
// touched five unexpected files is one thing to look at, not five.
export function headline(counts) {
  const of = counts.total ? '.of' : '';
  const total = counts.total;
  if (counts.out_of_scope > 0) {
    return {
      level: 'crit',
      label: t('headline.crit.label'),
      title: t('headline.crit.title', { n: counts.out_of_scope }),
      sub:
        counts.unexplained > 0
          ? t(`headline.crit.more${of}`, { total, n: counts.unexplained })
          : t(`headline.crit.rest${of}`, { total }),
    };
  }
  if (counts.unexplained > 0) {
    return {
      level: 'warn',
      label: t('headline.warn.label'),
      title: t('headline.warn.title', { n: counts.unexplained }),
      sub: t(`headline.warn.sub${of}`, { total }),
    };
  }
  return {
    level: 'ok',
    label: t('headline.ok.label'),
    title: t('headline.ok.title'),
    sub: t('headline.ok.sub'),
  };
}

function unique(list) {
  return [...new Set(list)];
}

// A handful of facts a person would ask first: how much, where, what else.
export function summaryFacts(data) {
  const obs = data.observations;
  const inProject = obs.filter((o) => o.root === 'project');
  const outside = obs.filter((o) => o.root === 'home' || o.root === 'system');
  const hosts = obs.filter((o) => o.root === 'network');
  const commands = obs.filter((o) => o.root === 'command');
  const flagged = (list) => list.filter((o) => o.verdict !== 'in_scope').length;
  const names = (list) => unique(list.map(displayTarget));
  // In a tile there is room for a name, not for a whole path.
  const short = (list) =>
    names(list).map((name) => (name.split('/').length > 3 ? `…/${name.split('/').slice(-2).join('/')}` : name));
  const changed = unique(inProject.filter((o) => o.op === 'write').map((o) => o.rel)).length;
  const removed = unique(inProject.filter((o) => o.op === 'delete').map((o) => o.rel)).length;

  return [
    {
      icon: 'folder',
      value: names(inProject).length,
      label: t('facts.inProject'),
      detail: t('facts.inProject.detail', { changed, removed }),
      flagged: flagged(inProject),
    },
    {
      icon: 'file',
      value: names(outside).length,
      label: t('facts.outside'),
      detail: short(outside).slice(0, 3).join(', ') || t('facts.none'),
      flagged: flagged(outside),
    },
    {
      icon: 'globe',
      value: names(hosts).length,
      label: t('facts.hosts'),
      detail: names(hosts).slice(0, 3).join(', ') || t('facts.none'),
      flagged: flagged(hosts),
    },
    {
      icon: 'terminal',
      value: names(commands).length,
      label: t('facts.commands'),
      detail: names(commands).slice(0, 5).join(', ') || t('facts.none'),
      flagged: flagged(commands),
    },
  ];
}

// ---- the order it moved in ----------------------------------------------------
//
// One step per request, in the order they were made. A step says which places
// it reached (the lanes), which permissions it used on what (the groups), and
// where the trail stands afterwards. Running a program is a permission, not a
// place: a step that only ran something is drawn at home base, the project,
// which is where commands run. So leaving the project shows as a bend out and
// back, never as a line that lingers outside.

export const PLACES = ['project', 'home', 'system', 'network'];
const STRONGEST_FIRST = ['delete', 'write', 'network', 'exec', 'read'];

function worse(a, b) {
  if (a === 'crit' || b === 'crit') return 'crit';
  if (a === 'warn' || b === 'warn') return 'warn';
  return 'ok';
}

const levelOf = (o) => (o.verdict === 'out_of_scope' ? 'crit' : o.verdict === 'unexplained' ? 'warn' : 'ok');

export function buildSteps(data) {
  return data.calls.map((call, i) => {
    const lanes = new Map();
    const groups = new Map();
    let level = 'ok';
    let declared = false;
    for (const o of call.observations) {
      const mine = levelOf(o);
      level = worse(level, mine);
      if (o.reason === 'matched') declared = true;
      if (o.root !== 'command') lanes.set(o.root, worse(lanes.get(o.root) ?? 'ok', mine));
      if (!groups.has(o.op)) groups.set(o.op, { op: o.op, targets: [], level: 'ok' });
      const group = groups.get(o.op);
      group.level = worse(group.level, mine);
      const target = displayTarget(o);
      if (!group.targets.includes(target)) group.targets.push(target);
    }
    const calm = declared ? 'purpose' : 'ordinary';
    const reached = PLACES.filter((place) => lanes.has(place));
    return {
      n: i + 1,
      call,
      t: call.t,
      level,
      status: level === 'ok' ? calm : level,
      lanes: reached.map((place) => ({ place, status: lanes.get(place) === 'ok' ? calm : lanes.get(place) })),
      far: reached.at(-1) ?? null,
      at: reached.length > 0 ? PLACES.indexOf(reached.at(-1)) : 0, // the lane the trail is on
      groups: STRONGEST_FIRST.filter((op) => groups.has(op)).map((op) => groups.get(op)),
    };
  });
}

function mergeRun(steps) {
  const groups = new Map();
  for (const step of steps) {
    for (const g of step.groups) {
      if (!groups.has(g.op)) groups.set(g.op, { op: g.op, targets: [], level: 'ok' });
      const merged = groups.get(g.op);
      for (const target of g.targets) if (!merged.targets.includes(target)) merged.targets.push(target);
    }
  }
  const status = steps.some((s) => s.status === 'purpose') ? 'purpose' : 'ordinary';
  const reached = new Set(steps.flatMap((s) => s.lanes.map((lane) => lane.place)));
  return {
    status,
    lanes: PLACES.filter((place) => reached.has(place)).map((place) => ({ place, status })),
    at: steps.at(-1).at,
    groups: STRONGEST_FIRST.filter((op) => groups.has(op)).map((op) => groups.get(op)),
  };
}

// Rows for the route view. A stretch of requests during which the trail stayed
// in one place and nothing needed a look is folded into one row (a request
// that only ran a program counts as staying in the project).
// Anything that needs a look always stands alone, so trouble is never hidden
// inside a fold.
export function foldSteps(steps, { open = new Set(), min = 3 } = {}) {
  const rows = [];
  let run = [];
  const places = (step) => (step.lanes.length > 1 ? step.lanes.map((lane) => lane.place).join('+') : `at:${step.at}`);
  const flush = () => {
    if (run.length >= min) {
      const id = run[0].call.call_id;
      rows.push({ type: 'run', id, open: open.has(id), steps: run, t: run[0].t, ...mergeRun(run) });
      if (open.has(id)) for (const step of run) rows.push({ type: 'step', inRun: true, ...step });
    } else {
      for (const step of run) rows.push({ type: 'step', inRun: false, ...step });
    }
    run = [];
  };
  for (const step of steps) {
    if (step.level !== 'ok') {
      flush();
      rows.push({ type: 'step', inRun: false, ...step });
      continue;
    }
    if (run.length > 0 && places(run[0]) !== places(step)) flush();
    run.push(step);
  }
  flush();
  return rows;
}

// How far out the requests went: each request counted once, at the farthest
// place it reached.
export function farthest(steps) {
  const counts = { project: 0, home: 0, system: 0, network: 0, none: 0 };
  for (const step of steps) counts[step.far ?? 'none'] += 1;
  return counts;
}

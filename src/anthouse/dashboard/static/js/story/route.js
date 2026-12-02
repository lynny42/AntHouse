// "The order it moved in": one row per request, top to bottom in the order
// they were made. A trail runs down four lanes (project, the rest of the
// computer, system folders, the internet) and bends outward whenever a request
// left the project, so "when did it go where" is a line you can follow. Next
// to the trail each row says, in the map's own colours, which permissions were
// used on what.
//
// Callers pass only requests that did something: every row has at least one group.
//
// Same idea as a commit graph (lanes and a line beside one row of text per
// step) and as the session views of security consoles (actions in order, the
// flagged one marked on its row).

import { formatClock } from '../model.js';
import { opLabel, t } from '../strings.js';
import { el } from '../dom.js';
import { PLACES } from './findings.js';

const d3 = globalThis.d3;
const ROW_H = 48; // must match .hop { height } in story.css
const MAX_ROWS = 600;
const MAX_GROUPS = 3;

const STATUS_KEY = { crit: 'status.beyond', warn: 'status.unexplained', purpose: 'status.purpose' };
const statusText = (status) => (STATUS_KEY[status] ? t(STATUS_KEY[status]) : '');

function shorten(target) {
  if (target.length <= 36) return target;
  const parts = target.split('/');
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : `${target.slice(0, 35)}…`;
}

function used(groups) {
  return el(
    'span',
    { class: 'hop-used' },
    groups.slice(0, MAX_GROUPS).map((g) =>
      el('span', { class: g.level === 'ok' ? 'used' : `used is-${g.level}`, title: g.targets.join('\n') }, [
        el('span', { class: `cell cell-${g.op} tag`, text: opLabel(g.op) }),
        el('code', { text: g.targets.length > 1 ? t('route.more', { first: shorten(g.targets[0]), n: g.targets.length - 1 }) : shorten(g.targets[0]) }),
      ]),
    ),
  );
}

// The picture beside the rows: lane rails, the trail, and a mark wherever a
// request touched a place. Every row is ROW_H tall, so y is just the index.
function trail(rows, laneWidth) {
  const x = (index) => index * laneWidth + laneWidth / 2;
  const y = (index) => index * ROW_H + ROW_H / 2;
  const height = rows.length * ROW_H;
  const svg = d3
    .create('svg')
    .attr('class', 'trail')
    .attr('width', laneWidth * PLACES.length)
    .attr('height', height)
    .attr('aria-hidden', 'true');

  svg
    .append('g')
    .selectAll('line')
    .data(PLACES)
    .join('line')
    .attr('class', (place) => `rail rail-${place}`)
    .attr('x1', (_, i) => x(i))
    .attr('x2', (_, i) => x(i))
    .attr('y1', 0)
    .attr('y2', height);

  const points = rows.map((row, i) => [x(row.at), y(i)]);
  // Run in from the top edge and out to the bottom, so the line never starts in mid-air.
  const line = d3.line().curve(d3.curveBumpY);
  svg
    .append('path')
    .attr('class', 'path')
    .attr('d', line([[points[0][0], 0], ...points, [points.at(-1)[0], height]]));

  rows.forEach((row, i) => {
    if (row.lanes.length === 0) return;
    const at = row.lanes.map((lane) => x(PLACES.indexOf(lane.place)));
    if (at.length > 1) {
      svg.append('line').attr('class', 'reach-across').attr('x1', at[0]).attr('x2', at.at(-1)).attr('y1', y(i)).attr('y2', y(i));
    }
    row.lanes.forEach((lane, k) => {
      const mark = svg
        .append('g')
        .attr('class', `spot spot-${lane.status}${row.type === 'run' ? ' spot-run' : ''}`)
        .attr('transform', `translate(${at[k]},${y(i)})`);
      if (lane.status === 'crit') {
        mark.append('rect').attr('x', -5.5).attr('y', -5.5).attr('width', 11).attr('height', 11).attr('transform', 'rotate(45)');
      } else if (lane.status === 'warn') {
        mark.append('rect').attr('x', -5).attr('y', -5).attr('width', 10).attr('height', 10).attr('rx', 2);
      } else {
        mark.append('circle').attr('r', row.type === 'run' ? 7 : 5);
      }
    });
  });
  return svg.node();
}

export function createRoute(container, { onPick, onToggle }) {
  let top = 0;
  container.addEventListener('scroll', () => {
    top = container.scrollTop;
  });

  function stepRow(row, picked) {
    const call = row.call;
    const isPicked = picked === call.call_id;
    // Older records have an explanation without the one-line headline.
    const said = call.intent?.headline || call.intent?.action_summary;
    return el(
      'li',
      {
        class: `hop is-${row.status}${row.inRun ? ' in-run' : ''}`,
        tabindex: '0',
        'data-step': call.call_id,
        'aria-selected': String(isPicked),
        on: {
          click: () => onPick(call.call_id),
          keydown: (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onPick(call.call_id);
            }
          },
        },
      },
      [
        el('span', { class: 'hop-num', text: String(row.n) }),
        el('span', { class: 'lane-gap' }),
        el('span', { class: 'hop-text' }, [
          el('span', {
            class: said ? 'hop-title' : 'hop-title is-plain',
            // No explanation: the strongest thing it did, in the noun style explanations use.
            text: said || t(`plain.${row.groups[0].op}`),
            title: call.summary,
          }),
          used(row.groups),
        ]),
        el('span', { class: 'last', text: formatClock(row.t).slice(0, 5) }),
        el('span', { class: `status status-${row.status}`, text: statusText(row.status) }),
      ],
    );
  }

  function runRow(row) {
    const toggle = () => onToggle(row.id);
    return el(
      'li',
      {
        class: `hop is-run is-${row.status}`,
        tabindex: '0',
        'aria-expanded': String(row.open),
        on: {
          click: toggle,
          keydown: (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              toggle();
            }
          },
        },
      },
      [
        el('span', { class: 'hop-num', text: `${row.steps[0].n}–${row.steps.at(-1).n}` }),
        el('span', { class: 'lane-gap' }),
        el('span', { class: 'hop-text' }, [
          el('span', { class: 'hop-title' }, [
            el('span', { class: 'twist', 'aria-hidden': 'true', text: row.open ? '▾' : '▸' }),
            document.createTextNode(t(`route.run.${PLACES[row.at]}`, { n: row.steps.length })),
          ]),
          used(row.groups),
        ]),
        el('span', { class: 'last', text: formatClock(row.t).slice(0, 5) }),
        el('span', { class: `status status-${row.status}`, text: statusText(row.status) }),
      ],
    );
  }

  return {
    render({ rows, picked, laneLabel }) {
      if (rows.length === 0) {
        container.replaceChildren(el('p', { class: 'empty', text: t('route.empty') }));
        return;
      }
      const keep = top;
      const shown = rows.slice(0, MAX_ROWS);
      const laneWidth = parseFloat(getComputedStyle(container).getPropertyValue('--lane-w')) || 60;
      container.replaceChildren(
        el('div', { class: 'hop-head', 'aria-hidden': 'true' }, [
          el('span', { class: 'hop-num', text: t('route.head.order') }),
          el('span', { class: 'lanes' }, PLACES.map((place) => el('span', { class: 'lane-name', text: laneLabel[place] }))),
          el('span', { text: t('route.head.what') }),
          el('span', { class: 'last', text: t('route.head.time') }),
          el('span', { class: 'status', text: t('head.compare') }),
        ]),
        el('div', { class: 'hop-body' }, [
          trail(shown, laneWidth),
          el('ol', { class: 'hops', 'aria-label': t('route.aria') }, shown.map((row) => (row.type === 'run' ? runRow(row) : stepRow(row, picked)))),
        ]),
        ...(rows.length > MAX_ROWS ? [el('p', { class: 'note', text: t('route.overflow', { n: rows.length - MAX_ROWS }) })] : []),
      );
      container.scrollTop = keep;
    },
    // Bring one request's row into view (after it was picked somewhere else).
    reveal(callId) {
      container.querySelector(`[data-step="${CSS.escape(callId)}"]`)?.scrollIntoView({ block: 'nearest' });
    },
  };
}

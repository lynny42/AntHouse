// Session view: the calls in order, each one read as
// request -> stated intent -> what actually happened.

import { countVerdicts, formatClock, riskOf } from '../model.js';
import { explainLabel, num, riskLabel, t } from '../strings.js';
import { el, verdictBadge } from '../dom.js';

const PAGE = 300;
// What is "selected" when the actions tied to no request are open, in place of a call id.
export const LOOSE = ':loose';

export function createCallList(container, { onSelectCall }) {
  let limit = PAGE;
  let latest = null;

  function row({ call, out, unexplained }, selectedId) {
    const classes = ['call-row'];
    if (out > 0) classes.push('has-out');
    if (unexplained > 0) classes.push('has-unexplained');

    const goal = call.intent
      ? el('div', { class: 'call-goal', text: call.intent.goal })
      : el('div', { class: 'call-goal is-missing', text: explainLabel(call.explain_status) });

    const risk = riskOf(call);
    const badges = el('div', { class: 'call-badges' }, [
      out > 0 && verdictBadge('out_of_scope', out),
      unexplained > 0 && verdictBadge('unexplained', unexplained),
      risk && risk !== 'low' && el('span', { class: 'tag', text: t('an.list.risk', { level: riskLabel(risk) }) }),
      call.outcome === 'failure' && el('span', { class: 'tag', text: t('an.list.failed') }),
    ]);

    return el(
      'button',
      {
        type: 'button',
        class: classes.join(' '),
        'aria-pressed': call.call_id === selectedId ? 'true' : 'false',
        on: { click: () => onSelectCall(call.call_id === selectedId ? null : call.call_id) },
      },
      [
        el('span', { class: 'call-time', text: formatClock(call.t) }),
        el('div', { class: 'call-main' }, [
          el('div', { class: 'call-title' }, [
            el('span', { class: 'call-tool', text: call.tool }),
            el('span', { class: 'call-summary', text: call.summary, title: call.summary }),
          ]),
          goal,
        ]),
        badges,
      ],
    );
  }

  // Programs and connections seen while watching that no request could be
  // named for. One row for all of them: it opens the list.
  function looseRow(loose, selectedId) {
    const counts = countVerdicts(loose);
    const classes = ['call-row', 'is-loose'];
    if (counts.out_of_scope > 0) classes.push('has-out');
    if (counts.unexplained > 0) classes.push('has-unexplained');
    return el(
      'button',
      {
        type: 'button',
        class: classes.join(' '),
        'aria-pressed': selectedId === LOOSE ? 'true' : 'false',
        on: { click: () => onSelectCall(selectedId === LOOSE ? null : LOOSE) },
      },
      [
        el('span', { class: 'call-time', text: formatClock(loose[0].t) }),
        el('div', { class: 'call-main' }, [
          el('div', { class: 'call-title' }, [el('span', { class: 'call-tool', text: t('an.loose.title') })]),
          el('div', { class: 'call-goal is-missing', text: t('an.loose.count', { n: num(loose.length) }) }),
        ]),
        el('div', { class: 'call-badges' }, [
          counts.out_of_scope > 0 && verdictBadge('out_of_scope', counts.out_of_scope),
          counts.unexplained > 0 && verdictBadge('unexplained', counts.unexplained),
        ]),
      ],
    );
  }

  function draw() {
    const { rows, loose = [], selectedId } = latest;
    if (rows.length === 0 && loose.length === 0) {
      container.replaceChildren(el('p', { class: 'empty', text: t('an.list.empty') }));
      return;
    }
    const nodes = rows.slice(0, limit).map((r) => row(r, selectedId));
    if (loose.length > 0 && rows.length <= limit) nodes.push(looseRow(loose, selectedId));
    if (rows.length > limit) {
      nodes.push(
        el('button', {
          type: 'button',
          class: 'more',
          text: t('an.list.more', { n: num(Math.min(PAGE, rows.length - limit)) }),
          on: {
            click: () => {
              limit += PAGE;
              draw();
            },
          },
        }),
      );
    }
    container.replaceChildren(...nodes);
  }

  return {
    render(next) {
      if (latest && next.rows.length !== latest.rows.length) limit = PAGE;
      latest = next;
      draw();
    },
  };
}

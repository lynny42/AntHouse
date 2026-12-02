// Session view: the calls in order, each one read as
// request -> stated intent -> what actually happened.

import { formatClock } from '../model.js';
import { explainLabel, num, riskLabel, t } from '../strings.js';
import { el, verdictBadge } from '../dom.js';

const PAGE = 300;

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

    const badges = el('div', { class: 'call-badges' }, [
      out > 0 && verdictBadge('out_of_scope', out),
      unexplained > 0 && verdictBadge('unexplained', unexplained),
      call.intent && call.intent.risk !== 'low' &&
        el('span', { class: 'tag', text: t('an.list.risk', { level: riskLabel(call.intent.risk) }) }),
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

  function draw() {
    const { rows, selectedId } = latest;
    if (rows.length === 0) {
      container.replaceChildren(el('p', { class: 'empty', text: t('an.list.empty') }));
      return;
    }
    const nodes = rows.slice(0, limit).map((r) => row(r, selectedId));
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

// One call, side by side: what was said (expected targets) against what was
// observed. This comparison is the point of the whole tool.

import { formatClock, formatDuration } from '../model.js';
import { explainLabel, getLang, reasonLabel, riskLabel, t, verdictLabel } from '../strings.js';
import { el, opChip, verdictKey } from '../dom.js';

function pretty(raw) {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function field(label, value) {
  return value ? [el('dt', { text: label }), el('dd', { text: value })] : [];
}

export function createDetail(container, { onClose, loadCall }) {
  let shownId = null;
  let shownLang = null;

  function expectedList(call) {
    if (call.targets.length === 0) return el('p', { class: 'empty', text: t('an.detail.expected.none') });
    return el(
      'ul',
      { class: 'rows' },
      call.targets.map((target) =>
        el('li', {}, [
          opChip(target.op),
          el('span', { class: 'path', text: target.path_or_glob }),
          el('span', { class: 'state', text: target.touched ? t('an.detail.touched') : t('an.detail.untouched') }),
          target.why && el('span', { class: 'why', text: target.why }),
        ]),
      ),
    );
  }

  function observedList(call) {
    if (call.observations.length === 0) return el('p', { class: 'empty', text: t('an.detail.observed.none') });
    return el(
      'ul',
      { class: 'rows' },
      call.observations.map((o) =>
        el('li', { class: o.verdict === 'out_of_scope' ? 'is-out' : o.verdict === 'unexplained' ? 'is-unexplained' : null }, [
          opChip(o.op),
          el('span', { class: 'path', text: o.target }),
          el('span', { class: 'state' }, [verdictKey(o.verdict), el('span', { text: verdictLabel(o.verdict) })]),
          el('span', { class: 'why', text: reasonLabel(o.reason) ?? o.reason }),
        ]),
      ),
    );
  }

  function draw(call, full) {
    const intent = full?.intent ?? null;
    const head = el('div', { class: 'detail-head' }, [
      el('h2', { text: `${call.tool} · ${formatClock(call.t)}` }),
      el('button', { type: 'button', text: t('an.detail.close'), on: { click: onClose } }),
    ]);
    const meta = el('p', {
      class: 'detail-meta',
      text: [
        call.prompted ? t('an.detail.prompted') : t('an.detail.unprompted'),
        call.outcome === 'failure' ? t('an.detail.failure') : call.outcome === 'success' ? t('an.detail.success') : null,
        formatDuration(call.duration_ms),
      ]
        .filter(Boolean)
        .join(' · '),
    });

    const request = [
      el('h3', { text: t('an.detail.request') }),
      el('pre', { class: 'raw', text: full ? pretty(full.call.raw_input_masked) : call.summary }),
    ];

    const stated = [
      el('h3', {}, [
        document.createTextNode(t('an.detail.stated')),
        el('span', { class: 'advisory', text: t('an.detail.advisory') }),
      ]),
      call.intent
        ? el('dl', { class: 'kv' }, [
            ...field(t('an.detail.goal'), call.intent.goal),
            ...field(t('an.detail.action'), call.intent.action_summary),
            ...field(t('an.detail.enables'), intent?.enables),
            ...field(t('an.detail.futureUse'), intent?.future_use),
            ...field(
              t('an.detail.risk'),
              `${riskLabel(call.intent.risk)}${intent?.risk_reason ? ` · ${intent.risk_reason}` : ''}`,
            ),
            ...field(t('an.detail.confidence'), riskLabel(call.intent.confidence)),
            ...field(t('an.detail.model'), intent?.explainer_model),
          ])
        : el('p', { class: 'empty', text: explainLabel(call.explain_status) }),
    ];

    container.replaceChildren(
      head,
      meta,
      ...request,
      ...stated,
      el('h3', { text: t('an.detail.expected') }),
      call.intent ? expectedList(call) : el('p', { class: 'empty', text: t('an.detail.expected.noIntent') }),
      el('h3', { text: t('an.detail.observed') }),
      observedList(call),
    );
  }

  return {
    async render(call) {
      container.hidden = call === null;
      if (call === null) {
        shownId = null;
        return;
      }
      // The same call in another language is drawn again.
      if (shownId === call.call_id && shownLang === getLang()) return;
      shownId = call.call_id;
      shownLang = getLang();
      draw(call, null);
      try {
        const full = await loadCall(call.call_id);
        if (shownId === call.call_id) draw(call, full);
      } catch {
        // The summary already on screen stays; the full input is optional.
      }
    },
  };
}

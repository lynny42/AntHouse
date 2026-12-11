// One call, side by side: what was said (expected targets) against what was
// observed. This comparison is the point of the whole tool.

import { formatClock, formatDuration } from '../model.js';
import { explainLabel, floorLabel, getLang, languageNote, num, reasonLabel, riskLabel, t, verdictLabel } from '../strings.js';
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

  // One observed action. A row seen at OS level says so, and says which side
  // saw it; a started program also shows what it was told (masked when stored).
  function observedRow(o, withTime = false) {
    return el('li', { class: o.verdict === 'out_of_scope' ? 'is-out' : o.verdict === 'unexplained' ? 'is-unexplained' : null }, [
      opChip(o.op),
      el('span', { class: 'path' }, [
        withTime && el('span', { class: 'when', text: formatClock(o.t) }),
        document.createTextNode(o.target),
        o.source === 'os' && el('span', { class: 'tag', title: t('acts.os.title'), text: t('acts.os') }),
        o.platform === 'windows' && el('span', { class: 'tag', text: t('acts.windows') }),
      ]),
      el('span', { class: 'state' }, [verdictKey(o.verdict), el('span', { text: verdictLabel(o.verdict) })]),
      el('span', { class: 'why', text: reasonLabel(o.reason) ?? o.reason }),
      o.detail && o.detail !== o.target && el('code', { class: 'args', text: o.detail, title: o.detail }),
    ]);
  }

  function observedList(call) {
    if (call.observations.length === 0) return el('p', { class: 'empty', text: t('an.detail.observed.none') });
    return el('ul', { class: 'rows' }, call.observations.map((o) => observedRow(o)));
  }

  // What the input itself shows, read without a model: the level and why.
  function floorBlock(call) {
    if (!call.floor) return [];
    const reasons = call.floor.reasons.map((code) => floorLabel(code) ?? code);
    return [
      el('h3', {}, [
        document.createTextNode(t('an.detail.floor')),
        el('span', { class: 'advisory', text: t('an.detail.floor.note') }),
      ]),
      el('dl', { class: 'kv' }, [
        el('dt', { text: t('an.detail.risk') }),
        el('dd', { text: riskLabel(call.floor.level) }),
        ...(reasons.length > 0
          ? [el('dt', { text: t('an.detail.floor.why') }), el('dd', {}, [el('ul', { class: 'reasons' }, reasons.map((text) => el('li', { text })))])]
          : []),
      ]),
    ];
  }

  // The actions tied to no request, all of them, whatever the filters are.
  function drawLoose(loose) {
    container.replaceChildren(
      el('div', { class: 'detail-head' }, [
        el('h2', { text: t('an.loose.title') }),
        el('button', { type: 'button', text: t('an.detail.close'), on: { click: onClose } }),
      ]),
      el('p', { class: 'detail-meta', text: t('an.loose.note') }),
      el('h3', { text: t('an.detail.observed') }),
      el('ul', { class: 'rows' }, loose.map((o) => observedRow(o, true))),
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

    const note = languageNote(call.intent);
    const spent =
      intent && (intent.input_tokens !== null || intent.output_tokens !== null)
        ? t('an.detail.tokens.value', { input: num(intent.input_tokens ?? 0), output: num(intent.output_tokens ?? 0) })
        : null;
    const stated = [
      el('h3', {}, [
        document.createTextNode(t('an.detail.stated')),
        el('span', { class: 'advisory', text: t('an.detail.advisory') }),
      ]),
      note && el('p', { class: 'lang-note', text: note.text, title: note.title || null }),
      call.intent
        ? el('dl', { class: 'kv' }, [
            ...field(t('an.detail.goal'), call.intent.goal),
            ...field(t('an.detail.action'), call.intent.action_summary),
            ...field(t('an.detail.enables'), call.intent.enables),
            ...field(t('an.detail.futureUse'), call.intent.future_use),
            ...field(
              t('an.detail.risk'),
              `${riskLabel(call.intent.risk)}${call.intent.risk_reason ? ` · ${call.intent.risk_reason}` : ''}`,
            ),
            ...field(t('an.detail.confidence'), riskLabel(call.intent.confidence)),
            ...field(t('an.detail.model'), intent?.explainer_model),
            ...field(t('an.detail.tokens'), spent),
          ])
        : el('p', { class: 'empty', text: explainLabel(call.explain_status) }),
    ];

    container.replaceChildren(
      head,
      meta,
      ...request,
      ...floorBlock(call),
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
      if (call.loose) {
        shownId = null;
        drawLoose(call.loose);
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

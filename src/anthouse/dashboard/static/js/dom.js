// Small DOM helpers. Text always goes in as a text node: paths, commands and
// model-written explanations are untrusted strings and are never parsed as HTML.

import { OPS, OP_LETTER } from './model.js';
import { opLabel, verdictLabel } from './strings.js';

export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'on') for (const [type, fn] of Object.entries(value)) node.addEventListener(type, fn);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child);
  }
  return node;
}

export function verdictKey(verdict) {
  return el('span', { class: `key key-${verdict}`, 'aria-hidden': 'true' });
}

export function verdictBadge(verdict, count) {
  const label = verdictLabel(verdict);
  return el('span', { class: 'badge', title: label }, [
    verdictKey(verdict),
    el('span', { text: count === undefined ? label : `${label} ${count}` }),
  ]);
}

export function opChip(op, on = true) {
  return el('span', {
    class: on ? `op op-${op}` : 'op op-off',
    title: on ? opLabel(op) : null,
    'aria-label': on ? opLabel(op) : null,
    'aria-hidden': on ? null : 'true',
    text: on ? OP_LETTER[op] : '·',
  });
}

// Compact activity flags, one fixed slot per kind, like "R W · · D".
export function opFlags(counts) {
  return el('span', { class: 'flags' }, OPS.map((op) => opChip(op, counts[op] > 0)));
}

export function createTooltip(node) {
  return {
    show(content, x, y) {
      node.replaceChildren(...[].concat(content));
      node.hidden = false;
      const { width, height } = node.getBoundingClientRect();
      const left = Math.min(x + 14, window.innerWidth - width - 8);
      const top = y + 16 + height > window.innerHeight ? y - height - 10 : y + 16;
      node.style.setProperty('transform', `translate(${Math.max(8, left)}px, ${Math.max(8, top)}px)`);
    },
    hide() {
      node.hidden = true;
    },
  };
}

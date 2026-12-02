// Which language the page speaks, and the switch in the top bar. Browser only:
// strings.js stays pure so the wording can be tested in Node.
//
// The language is taken, in this order, from "?lang=ko|en" in the address, the
// choice saved by the switch, and the browser's own language.

import { LANGS, getLang, setLang, t } from './strings.js';

const KEY = 'anthouse.lang';
const ATTRS = ['aria-label', 'title', 'placeholder'];

function fromAddress() {
  const asked = new URLSearchParams(window.location.search).get('lang');
  return LANGS.includes(asked) ? asked : null;
}

function saved() {
  try {
    const value = localStorage.getItem(KEY);
    return LANGS.includes(value) ? value : null;
  } catch {
    return null; // storage can be blocked; the browser's language still works
  }
}

function resolve() {
  return fromAddress() ?? saved() ?? ((navigator.language ?? '').toLowerCase().startsWith('ko') ? 'ko' : 'en');
}

// Put `text` where the element's own text is, leaving child elements (a count,
// a select, a colour swatch) and the spacing around the text as they are.
function setOwnText(node, text) {
  for (const child of node.childNodes) {
    if (child.nodeType !== Node.TEXT_NODE || child.nodeValue.trim() === '') continue;
    const [, lead, tail] = /^(\s*)[\s\S]*?(\s*)$/.exec(child.nodeValue);
    child.nodeValue = lead + text + tail;
    return;
  }
  node.append(text);
}

// Static text in the HTML carries its dictionary key: data-i18n="key" for the
// element's text, data-i18n-aria-label="key" (and -title, -placeholder) for
// attributes. The Korean written in the HTML is only what shows before this runs.
function applyStatic() {
  const lang = getLang();
  document.documentElement.lang = lang;
  for (const node of document.querySelectorAll('[data-i18n]')) setOwnText(node, t(node.dataset.i18n));
  for (const attr of ATTRS) {
    for (const node of document.querySelectorAll(`[data-i18n-${attr}]`)) {
      node.setAttribute(attr, t(node.getAttribute(`data-i18n-${attr}`)));
    }
  }
  for (const button of document.querySelectorAll('[data-lang]')) {
    button.setAttribute('aria-pressed', String(button.dataset.lang === lang));
  }
  // A language asked for in the address goes along to the other page.
  const carried = fromAddress() ? `?lang=${lang}` : '';
  for (const link of document.querySelectorAll('a[data-page]')) link.setAttribute('href', link.dataset.page + carried);
}

function choose(lang) {
  setLang(lang);
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    // not saved; the choice still holds for this page
  }
  // An address that names a language would win over the saved choice on reload.
  if (fromAddress()) {
    const query = new URLSearchParams(window.location.search);
    query.set('lang', lang);
    history.replaceState(history.state, '', `${window.location.pathname}?${query}${window.location.hash}`);
  }
  applyStatic();
}

// Call once at startup, before anything is drawn. `onChange` redraws whatever
// the page built in script.
export function initLang(onChange) {
  setLang(resolve());
  applyStatic();
  for (const button of document.querySelectorAll('[data-lang]')) {
    button.addEventListener('click', () => {
      if (button.dataset.lang === getLang()) return;
      choose(button.dataset.lang);
      onChange();
    });
  }
}

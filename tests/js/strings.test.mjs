import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as strings from '../../src/anthouse/dashboard/static/js/strings.js';

const { DICT, getLang, setLang, t } = strings;

// Every placeholder name in a template, "{n}" and "{n|one|other}" alike.
const placeholders = (text) => [...new Set([...text.matchAll(/\{(\w+)(?:\|[^}]*)?\}/g)].map((m) => m[1]))].sort();

function inEnglish(run) {
  setLang('en');
  try {
    run();
  } finally {
    setLang('ko');
  }
}

test('the two dictionaries have exactly the same keys', () => {
  assert.deepEqual(Object.keys(DICT), ['ko', 'en']);
  assert.deepEqual(Object.keys(DICT.en).sort(), Object.keys(DICT.ko).sort());
});

test('each key uses the same placeholders in both languages, and no entry is empty', () => {
  for (const key of Object.keys(DICT.ko)) {
    assert.notEqual(DICT.ko[key].trim(), '', key);
    assert.notEqual(DICT.en[key].trim(), '', key);
    assert.deepEqual(placeholders(DICT.en[key]), placeholders(DICT.ko[key]), key);
  }
});

test('Korean is the language until another is set, and unknown languages are ignored', () => {
  assert.equal(getLang(), 'ko');
  assert.equal(strings.locale(), 'ko-KR');
  assert.equal(setLang('fr'), 'ko');
  assert.equal(t('op.read'), '읽기');
  inEnglish(() => {
    assert.equal(getLang(), 'en');
    assert.equal(strings.locale(), 'en-US');
    assert.equal(t('op.read'), 'Read');
  });
  assert.equal(getLang(), 'ko');
});

test('placeholders: values go in as they are, and English picks one or many', () => {
  assert.equal(t('perm.places', { n: 3 }), '3곳');
  assert.equal(t('route.more', { first: 'a.py', n: 2 }), 'a.py 외 2곳');
  // A value that looks like a placeholder is not read as one.
  assert.equal(t('list.why', { text: '{target}', target: '{n}' }), '{target}: {n}');
  // A missing value leaves the placeholder visible; an unknown key shows as itself.
  assert.equal(t('perm.places'), '{n}곳');
  assert.equal(t('no.such.key'), 'no.such.key');
  inEnglish(() => {
    assert.equal(t('perm.places', { n: 1 }), '1 place');
    assert.equal(t('perm.places', { n: 3 }), '3 places');
    assert.equal(t('perm.places', { n: 0 }), '0 places');
    assert.equal(t('route.more', { first: 'a.py', n: 2 }), 'a.py +2 more');
    // Numbers already written out for the reader still count as one or many.
    assert.equal(t('an.hist.aria', { n: '1' }), 'Bar chart of actions over time. 1 action shown.');
    assert.equal(t('an.hist.aria', { n: '1,200' }), 'Bar chart of actions over time. 1,200 actions shown.');
  });
});

test('label families: the glossary words, and a fallback for values the page does not know', () => {
  assert.deepEqual(['read', 'write', 'exec', 'network', 'delete'].map(strings.opLabel), ['읽기', '쓰기', '실행', '접속', '삭제']);
  assert.equal(strings.verdictLabel('out_of_scope'), '범위 밖');
  assert.equal(strings.reasonLabel('something_new'), undefined);
  assert.equal(strings.explainLabel('something_new'), '해석 기록이 없습니다');
  inEnglish(() => {
    assert.deepEqual(['read', 'write', 'exec', 'network', 'delete'].map(strings.opLabel), ['Read', 'Write', 'Run', 'Network', 'Delete']);
    assert.deepEqual(['in_scope', 'out_of_scope', 'unexplained'].map(strings.verdictLabel), ['In scope', 'Out of scope', 'Unexplained']);
    assert.equal(t('status.purpose'), 'In purpose');
    assert.equal(t('status.beyond.n', { n: 2 }), 'Beyond purpose 2');
    assert.equal(t('bar.local'), 'Local only · read-only');
    assert.equal(t('notice.demo'), 'This is a made-up example session, not a real record.');
    assert.equal(strings.explainLabel('something_new'), 'No explanation on record');
  });
});

test('Korean note forms are the sentences with the ending swapped, nothing else', () => {
  const notes = Object.keys(DICT.ko).filter((key) => key.startsWith('note.'));
  assert.equal(notes.length, 26);
  for (const key of notes) {
    assert.equal(DICT.ko[key], DICT.ko[key.replace(/^note\./, 'find.')].replace(/습니다$/, '음'), key);
  }
});

test('every reason the comparison can give has a sentence in both languages', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../../src/anthouse/compare.py', import.meta.url), 'utf8');
  const reasons = [...source.matchAll(/^REASON_\w+ = "(\w+)"/gm)].map((m) => m[1]);
  assert.ok(reasons.includes('routine') && reasons.length >= 9, reasons.join(' '));
  for (const reason of reasons) {
    assert.ok(DICT.ko[`reason.${reason}`], `ko ${reason}`);
    assert.ok(DICT.en[`reason.${reason}`], `en ${reason}`);
  }
});

test('every reason for a risk floor has a sentence in both languages, the same as the panel shows', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../../src/anthouse/explain.py', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('FLOOR_REASON = {'), source.indexOf('NOTHING_CHANGES'));
  for (const language of ['ko', 'en']) {
    const part = block.slice(block.indexOf(`"${language}": {`));
    const entries = [...part.slice(0, part.indexOf('},')).matchAll(/^\s+"(\w+)": "(.*)",$/gm)];
    assert.ok(entries.length >= 12, `${language} ${entries.length}`);
    for (const [, code, sentence] of entries) {
      // The page writes the same sentence, without the full stop it does not use.
      assert.equal(DICT[language][`floor.${code}`], sentence.replace(/\.$/, ''), `${language} ${code}`);
    }
  }
  assert.equal(strings.floorLabel('network'), '외부 주소에 접속합니다');
  assert.equal(strings.floorLabel('something_new'), undefined);
});

test('an explanation not shown as written says so, in the page language', async () => {
  const { languageNote, setLang } = await import('../../src/anthouse/dashboard/static/js/strings.js');
  setLang('en');
  assert.equal(languageNote({ isTranslated: false, isMissing: false }), null);
  assert.equal(languageNote(null), null);
  assert.deepEqual(languageNote({ isTranslated: true, isMissing: false, language: 'ko', written: { goal: '내용을 확인하려고' } }), {
    text: 'Translated from Korean',
    title: 'As written: 내용을 확인하려고',
  });
  assert.equal(languageNote({ isTranslated: false, isMissing: true, language: 'ko' }).text, 'Written in Korean · not translated yet');
  assert.equal(languageNote({ isTranslated: true, isMissing: true, language: 'ko' }).text, 'Written in Korean · only partly translated');
  setLang('ko');
  assert.equal(languageNote({ isTranslated: true, isMissing: false, language: 'en', written: {} }).text, '영어에서 번역됨');
  // A sentence whose language could not be told is taken to be in the other one.
  assert.equal(languageNote({ isTranslated: false, isMissing: true, language: null }).text, '영어로 쓰인 설명 · 아직 번역 없음');
});

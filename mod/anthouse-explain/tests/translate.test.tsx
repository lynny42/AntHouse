import type { ModelCompleteResult, On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'anthouse-explain',
  component: 'Pane',
  requestId: 'anthouse',
  props: {
    title: '권한 요청 해석',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

type Sent = { step: string; payload: Record<string, unknown> }
type Unanswered = Extract<ModelCompleteResult, { isAnswered: false }>
const USAGE = { input_tokens: 300, output_tokens: 120, cache_read_input_tokens: 10, cache_creation_input_tokens: 0 }
type Asked = { system: string; prompt: string; maxTokens?: number }

// What stands for the `anthouse` command and the model while a session's
// explanations are translated. `pending` is the hashes still untranslated;
// a batch is two of them. `answers` says whether the model answers at all.
function world(on: On, pending: string[], answers = true) {
  const sent: Sent[] = []
  const asked: Asked[] = []
  const left = [...pending]
  const plan = (sentences: number) => ({ sentences, requests: Math.ceil(sentences / 2), input: sentences * 100, output: sentences * 80 })
  on('session.id', () => ({ value: 's1' }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', (_, e) => {
    const payload = JSON.parse(e.init?.stdin ?? '{}') as Record<string, unknown>
    const name = e.argv[1] ?? ''
    sent.push({ step: name, payload })
    let answer: Record<string, unknown> = { ok: true }
    if (name === 'translate-plan') answer = { ok: true, targets: { en: plan(left.length), ko: plan(0) } }
    if (name === 'translate-prepare') {
      const skip = new Set(payload.skip as string[])
      const open = left.filter(id => !skip.has(id))
      const requests = []
      for (let at = 0; at < open.length && requests.length < 3; at += 2) {
        requests.push({ ids: open.slice(at, at + 2), system: 'S', prompt: `P${at}` })
      }
      answer = { ok: true, language: payload.language, remaining: open.length, max_tokens: 4096, requests }
    }
    if (name === 'translate-store') {
      // The second sentence of a batch is one the checks do not accept.
      const ids = payload.ids as string[]
      const kept = ids.slice(0, 1)
      for (const id of kept) left.splice(left.indexOf(id), 1)
      answer = { ok: true, language: payload.language, stored: kept.length, failed: ids.slice(1), remaining: left.length }
    }

    return { value: { exitCode: 0, stdout: JSON.stringify(answer), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('model.complete', (_, e) => {
    asked.push({ system: e.system ?? '', prompt: String(e.prompt), maxTokens: e.maxTokens })

    if (!answers) return { value: { isAnswered: false, reason: 'empty-reply', usage: USAGE } as Unanswered }

    return {
      value: {
        isAnswered: true as const,
        text: '[{"n": 1, "text": "Reads the notes file."}]',
        usage: USAGE,
      },
    }
  })

  return { sent, asked }
}

test('the button first says what translating would cost, and spends nothing until asked', { options: { language: 'ko' } }, async ($, on) => {
  mock.clock(on, { now: 1_796_100_000_000 })
  const { sent, asked } = world(on, ['a', 'b', 'c', 'd'])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const has = async (text: RegExp) => Boolean(await ui.find({ type: 'Text', text }))

  await ui.press({ key: 'translate' })
  expect(sent.map(one => one.step)).toEqual(['translate-plan'])
  expect(asked).toEqual([])
  // The offer names how many sentences, how many requests, and the expected tokens.
  expect(await has(/한국어.*4개.*영어.*2번.*720/)).toBe(true)
  // Nothing is in English to translate into Korean, so that is not offered.
  expect(Boolean(await ui.find({ key: 'translate-ko' }))).toBe(false)

  await ui.press({ key: 'translate-close' })
  expect(asked).toEqual([])
  expect(await has(/720/)).toBe(false)
  await ui.unmount()
})

test('a run asks the model in rounds, hands each answer to the command, and says what it really spent', { options: { language: 'ko' } }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_796_100_000_000 })
  const { sent, asked } = world(on, ['a', 'b', 'c', 'd'])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  await ui.press({ key: 'translate' })
  await ui.press({ key: 'translate-en' })
  await clock.advance(10)

  // Two batches of two; of each, one sentence is kept and one refused.
  expect(asked.length).toBe(2)
  expect(asked.every(one => one.system === 'S' && one.maxTokens === 4096)).toBe(true)
  const stored = sent.filter(one => one.step === 'translate-store')
  expect(stored.map(one => one.payload.ids)).toEqual([['a', 'b'], ['c', 'd']])
  expect(stored.every(one => one.payload.language === 'en' && typeof one.payload.text === 'string')).toBe(true)
  expect((stored[0]?.payload.usage as { input_tokens: number }).input_tokens).toBe(300)
  // What was refused is not asked for again: the next round is told to skip it, and has nothing left.
  const prepares = sent.filter(one => one.step === 'translate-prepare')
  expect(prepares.map(one => one.payload.skip)).toEqual([[], ['b', 'd']])

  // 2 translated; 2 × (300 + 10) in, 2 × 120 out; 2 left as they were written.
  expect(Boolean(await ui.find({ type: 'Text', text: /영어로 2문장.*620.*240/ }))).toBe(true)
  expect(Boolean(await ui.find({ type: 'Text', text: /2문장은 번역하지 못해/ }))).toBe(true)
  await ui.unmount()
})

test('a model that does not answer ends the run instead of being asked for ever', async ($, on) => {
  const { sent, asked } = world(on, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n'], false)
  const clock = mock.clock(on, { now: 1_796_100_000_000 })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  await ui.press({ key: 'translate' })
  await ui.press({ key: 'translate-en' })
  await clock.advance(10)

  // Two rounds of three requests with nothing kept, then it stops.
  expect(asked.length).toBe(6)
  expect(sent.filter(one => one.step === 'translate-store')).toEqual([])
  expect(Boolean(await ui.find({ key: 'translate' }))).toBe(true)
  await ui.unmount()
})

test('the command says the cost with no language, and starts with one', { options: { language: 'en' } }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_796_100_000_000 })
  const { sent, asked } = world(on, ['a', 'b'])

  const told = await $.command.run({ command: 'anthouse-translate' } as Parameters<typeof $.command.run>[0])
  expect(told.text).toMatch(/Korean into English: 2 sentences, about 360 tokens/)
  expect(told.text).toMatch(/\/anthouse-translate en/)
  expect(asked).toEqual([])

  const started = await $.command.run({ command: 'anthouse-translate', args: 'en' } as Parameters<typeof $.command.run>[0])
  expect(started.text).toMatch(/English/)
  await clock.advance(10)
  expect(asked.length).toBe(1)
  expect(sent.filter(one => one.step === 'translate-store').length).toBe(1)
  expect(sent.every(one => one.payload.session_id === 's1')).toBe(true)
})

test('with "all" the command covers every recorded session', { options: { language: 'en' } }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_796_100_000_000 })
  const { sent, asked } = world(on, ['a', 'b'])

  await $.command.run({ command: 'anthouse-translate', args: 'all' } as Parameters<typeof $.command.run>[0])
  expect(asked).toEqual([])
  await $.command.run({ command: 'anthouse-translate', args: 'en all' } as Parameters<typeof $.command.run>[0])
  await clock.advance(10)
  expect(asked.length).toBe(1)
  expect(sent.map(one => one.payload.session_id)).toEqual(['*', '*', '*', '*'])
})

test('on the terminal the pane says how the translation went', { options: { language: 'en' } }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_796_100_000_000 })
  world(on, ['a', 'b'])
  await $.command.run({ command: 'anthouse-translate', args: 'en' } as Parameters<typeof $.command.run>[0])
  await clock.advance(10)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(Boolean(await ui.find({ type: 'Text', text: /translated into English: 1 \(310 input · 120 output/ }))).toBe(true)
  await ui.unmount()
})

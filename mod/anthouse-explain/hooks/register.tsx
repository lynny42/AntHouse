// anthouse side panel.
//
// When a tool call is about to be put to the person for approval, this mod
// explains it in a pane beside the chat: why the agent wants it, what it does,
// what approving makes possible, and how risky it is.
//
// It never changes a permission decision. The `tool.check` hook only reads the
// verdict the engine reached and passes it on unchanged; the explanation is
// written afterwards, on a timer, so the approval dialog is never delayed.
//
// Masking, the checks read straight from the call's input, validation of the
// model's answer and storage all live in the `anthouse` command (Python), so
// they are the same code the dashboard and the tests use. This module only
// asks the model and draws.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Entry, Intent, Seen, Translation, TranslationPlan } from '../types'

import { drawRequest } from './draw'
import { WORDS, detect, isLanguage } from './words'
import type { Language } from './words'

const PANE = 'anthouse'
const KEEP = 20

const entries = atom({ plugin: 'anthouse-explain', key: 'entries' } as const, [], {
  shape: 'entries-4',
})
// Which entry the pane shows ('' for the newest).
const open = atom({ plugin: 'anthouse-explain', key: 'open' } as const, '')
// What the last press of the dashboard button came to ('' for nothing to say).
const dash = atom({ plugin: 'anthouse-explain', key: 'dash' } as const, '')

// Where translating the session's stored explanations stands.
const translation = atom({ plugin: 'anthouse-explain', key: 'translation' } as const, { phase: 'idle' } as Translation)

const RISK_COLOR = { low: 'inactive', medium: 'warning', high: 'error' } as const

function clock(at: number) {
  const d = new Date(at)
  const two = (n: number) => String(n).padStart(2, '0')

  return `${two(d.getHours())}:${two(d.getMinutes())}`
}

type Assessment = { risk: Entry['risk']; checks: string[]; observed: Seen[]; uncovered: Seen[] }
type Prepared = { explain: boolean; system: string; prompt: string; summary: string; assessment: Assessment }
type Stored = { status: Entry['status']; intent: Intent | null; assessment: Assessment }

// Settings, filled in by register() from the mod's options.
const config: { command: string; model: string; language: 'auto' | Language } = {
  command: 'anthouse',
  model: 'haiku',
  language: 'auto',
}
// Under `auto`, the language the person was last seen writing in.
let heard: Language | undefined
// How many of the person's own latest messages `auto` goes by.
const OWN = 5

// The language in force: the setting, or under `auto` what the person writes
// in, and English until they have written anything.
function tongue(): Language {
  return config.language === 'auto' ? (heard ?? 'en') : config.language
}

// Under `auto`, note the language of the person's own latest messages. Rows
// with no text (tool results) say nothing about it and are passed over.
function hear(messages: readonly { role: string; text: string }[]) {
  if (config.language !== 'auto') return
  const own = messages.filter(m => m.role === 'user' && m.text.trim() !== '').slice(-OWN)
  if (own.length > 0) heard = detect(own.map(m => m.text))
}

// The language in force after a fresh look at the conversation.
async function settle($: EngineInterface): Promise<Language> {
  if (config.language === 'auto') {
    try {
      const messages = await $.session.messages({ last: 200 })
      if (Array.isArray(messages)) hear(messages)
    } catch {
      // No conversation to read: keep what was heard before.
    }
  }

  return tongue()
}
// Calls already taken up in this load, so a re-asked check is explained once.
const seen = new Set<string>()
// What the hooks did lately, for the self-check. Tool names and outcomes
// only: never a command, a path or anything else from a call's input.
const trail: string[] = []

function note(text: string) {
  trail.push(text)
  if (trail.length > 40) trail.shift()
}

// One step of the anthouse pipeline: JSON in on stdin, JSON out on stdout.
// The argument vector is fixed; nothing from the call reaches a shell.
async function step<T>($: EngineInterface, name: string, payload: unknown): Promise<T | null> {
  try {
    const ran = await $.process.run([config.command, name], {
      stdin: JSON.stringify(payload),
      timeoutMs: 15000,
    })
    if (ran.exitCode !== 0) {
      note(WORDS[tongue()].trail.exit(name, ran.exitCode))
      return null
    }
    const answer = JSON.parse(ran.stdout) as { ok?: boolean; error?: string }
    const trail = WORDS[tongue()].trail
    note(answer.ok === true ? trail.done(name) : trail.refused(name, answer.error ?? '?'))
    return answer.ok === true ? (answer as T) : null
  } catch (error) {
    note(WORDS[tongue()].trail.failed(name, String(error).slice(0, 60)))
    return null
  }
}

function put($: EngineInterface, entry: Entry) {
  return update($, entries, list =>
    [...list.filter(one => one.id !== entry.id), entry].slice(-KEEP),
  )
}

// Bring a request to the front and the pane to its top, so a press always
// lands in the same place whatever was scrolled into view before.
async function show($: EngineInterface, id: string) {
  await update($, open, () => id)
  await update($, dash, () => '')
  await $.ui.scroll({ in: PANE, to: 'start' }).catch(() => undefined)
}

// Start the dashboard if it is not running and open it on this request.
async function openDashboard($: EngineInterface, callId: string, language: Language) {
  const words = WORDS[language]
  await update($, dash, () => words.dashOpening)
  const sessionId = await $.session.id()
  const opened = await step<{ url: string; opened: boolean }>($, 'open-dashboard', {
    session_id: sessionId,
    call_id: callId,
    language,
  })
  await update($, dash, () =>
    opened === null ? words.dashFailed : opened.opened ? words.dashOpened : words.dashAddress(opened.url),
  )
}

// ---- the same explanations in the other language ------------------------------
//
// The dashboard can be read in Korean or English, but an explanation is
// written once, in the language of its request. On the person's press (never
// by itself: it spends tokens) the stored sentences that are only in the other
// language are translated and kept, so each is paid for once. The command
// picks what to send, and checks and stores what comes back; this only asks
// the model. Nothing a verdict or a risk level rests on is translated.

type TranslateRequest = { ids: string[]; system: string; prompt: string }
type TranslatePrepared = { remaining: number; max_tokens: number; requests: TranslateRequest[] }
type TranslateStored = { stored: number; failed: string[]; remaining: number }

// Set by the stop button; read between rounds of requests.
let isStopAsked = false
let isTranslating = false

const count = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+$)/g, ',')

// In place of a session id: every session on record.
const EVERY_SESSION = '*'

async function planTranslation($: EngineInterface, isEverySession = false) {
  const sessionId = isEverySession ? EVERY_SESSION : await $.session.id()
  const planned = await step<{ targets: { ko: TranslationPlan; en: TranslationPlan } }>($, 'translate-plan', {
    session_id: sessionId,
  })

  return planned?.targets ?? null
}

// Count what there is to translate and show what it would cost. Spends nothing.
async function offerTranslation($: EngineInterface) {
  if (isTranslating) return
  await update($, translation, () => ({ phase: 'looking' as const }))
  const plan = await planTranslation($)
  await update($, translation, (): Translation =>
    plan === null
      ? { phase: 'failed' }
      : plan.ko.sentences + plan.en.sentences === 0
        ? { phase: 'none' }
        : { phase: 'offer', plan },
  )
}

// Start a run without holding the press (or the command) that asked for it.
async function startTranslation($: EngineInterface, target: Language, isEverySession = false) {
  if (isTranslating) return
  await update($, translation, (): Translation => ({ phase: 'running', target, total: 0, translated: 0 }))
  $.clock.after(1, () => {
    void translate($, target, isEverySession).catch(() => undefined)
  })
}

async function translate($: EngineInterface, target: Language, isEverySession = false) {
  if (isTranslating) return
  isTranslating = true
  isStopAsked = false
  const sessionId = isEverySession ? EVERY_SESSION : await $.session.id()
  const state: Translation = { phase: 'running', target, total: 0, translated: 0, left: 0, input: 0, output: 0 }
  const skip: string[] = []
  let emptyRounds = 0
  try {
    for (;;) {
      const prepared = await step<TranslatePrepared>($, 'translate-prepare', {
        session_id: sessionId,
        language: target,
        skip,
      })
      if (prepared === null) {
        state.phase = (state.translated ?? 0) > 0 ? 'done' : 'failed'
        break
      }
      if (state.total === 0) state.total = prepared.remaining
      await update($, translation, () => ({ ...state }))
      if (prepared.requests.length === 0) {
        state.phase = 'done'
        break
      }
      // A round's requests go out together; each answer is checked and stored by the command.
      const round = await Promise.all(
        prepared.requests.map(async request => {
          const answer = await $.model.complete({
            model: config.model,
            system: request.system,
            prompt: request.prompt,
            effort: 'low',
            maxTokens: prepared.max_tokens,
            timeoutMs: 90000,
          })
          if (!answer.isAnswered) {
            // A reply that came back empty was still paid for.
            const spent = 'usage' in answer ? answer.usage : undefined

            return {
              stored: 0,
              failed: request.ids,
              input: spent ? spent.input_tokens + spent.cache_read_input_tokens + spent.cache_creation_input_tokens : 0,
              output: spent?.output_tokens ?? 0,
            }
          }
          const stored = await step<TranslateStored>($, 'translate-store', {
            session_id: sessionId,
            language: target,
            ids: request.ids,
            text: answer.text,
            model: config.model,
            usage: answer.usage,
          })
          const usage = answer.usage

          return {
            stored: stored?.stored ?? 0,
            failed: stored?.failed ?? request.ids,
            input: usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens,
            output: usage.output_tokens,
          }
        }),
      )
      let stored = 0
      for (const one of round) {
        stored += one.stored
        // What a model did not give is not asked for again in this run.
        skip.push(...one.failed)
        state.input = (state.input ?? 0) + one.input
        state.output = (state.output ?? 0) + one.output
      }
      state.translated = (state.translated ?? 0) + stored
      state.left = skip.length
      await update($, translation, () => ({ ...state, isStopping: isStopAsked }))
      // The model not answering at all, twice running, is not worth a third round of tokens.
      emptyRounds = stored === 0 ? emptyRounds + 1 : 0
      if (isStopAsked || emptyRounds >= 2) {
        state.phase = 'done'
        state.isStopped = true
        break
      }
    }
  } catch {
    state.phase = (state.translated ?? 0) > 0 ? 'done' : 'failed'
    state.isStopped = true
  } finally {
    isTranslating = false
    await update($, translation, () => ({ ...state, isStopping: false })).catch(() => undefined)
  }
}

// What the pane says about a translation, in the pane's language.
function translationLine(state: Translation, language: Language): string {
  const words = WORDS[language]
  const to = state.target === undefined ? '' : words.languageName[state.target]
  if (state.phase === 'looking') return words.translateLooking
  if (state.phase === 'none') return words.translateNone
  if (state.phase === 'failed') return words.translateFailed
  if (state.phase === 'running') {
    return state.isStopping === true
      ? words.translateStopping
      : words.translateRunning(to, count(state.translated ?? 0), count(state.total ?? 0))
  }
  if (state.phase === 'done') {
    return (
      words.translateDone(to, count(state.translated ?? 0), count(state.input ?? 0), count(state.output ?? 0)) +
      ((state.left ?? 0) > 0 ? words.translateLeft(count(state.left ?? 0)) : '') +
      (state.isStopped === true ? words.translateStopped : '')
    )
  }

  return ''
}

// One line per language that has something to translate into it: how much, and the expected cost.
function offerLines(state: Translation, language: Language): { target: Language; text: string }[] {
  const words = WORDS[language]
  const lines: { target: Language; text: string }[] = []
  for (const target of ['en', 'ko'] as const) {
    const plan = state.plan?.[target]
    if (plan === undefined || plan.sentences === 0) continue
    const from = words.languageName[target === 'en' ? 'ko' : 'en']
    lines.push({
      target,
      text: words.translateOffer(
        from,
        words.languageName[target],
        count(plan.sentences),
        count(plan.requests),
        count(plan.input + plan.output),
        config.model,
      ),
    })
  }

  return lines
}

async function explain($: EngineInterface, id: string, tool: string, input: unknown) {
  const [sessionId, cwd, at] = await Promise.all([$.session.id(), $.session.cwd(), $.clock.now()])
  let context: { role: string; text: string }[] = []
  try {
    // Most recent rows of an agent's turn are tool calls with no text, so take
    // the last few rows that actually say something: that is where the reason
    // for a call is stated.
    const messages = await $.session.messages()
    context = messages
      .filter(m => m.text.trim() !== '')
      .slice(-6)
      .map(m => ({ role: m.role, text: m.text.slice(-1500) }))
    hear(messages)
    note(WORDS[tongue()].trail.context(messages.length, context.length))
  } catch (error) {
    // No conversation to draw on: the explanation says so rather than guess.
    note(WORDS[tongue()].trail.contextFailed(String(error).slice(0, 60)))
  }
  // Settled here, once, for the whole of this request: the prompt, the reasons
  // the command reads from the input, and the sheet all use this language.
  const language = tongue()

  const prepared = await step<Prepared>($, 'prepare', {
    session_id: sessionId,
    cwd,
    call_id: id,
    tool,
    input,
    context,
    language,
  })
  const entry: Entry = {
    id,
    tool,
    summary: prepared?.summary ?? tool,
    language,
    at,
    changedAt: at,
    status: prepared === null ? 'unavailable' : prepared.explain ? 'working' : 'static',
    risk: prepared?.assessment.risk ?? 'medium',
    checks: prepared?.assessment.checks ?? [],
    observed: prepared?.assessment.observed ?? [],
    uncovered: [],
    intent: null,
  }
  await put($, entry)
  // A new request always comes to the front, and the pane comes forward for it.
  await $.ui.open({ id: PANE, title: WORDS[language].paneTitle })
  await show($, '')
  if (prepared === null || !prepared.explain) return

  const answer = await $.model.complete({
    model: config.model,
    system: prepared.system,
    prompt: prepared.prompt,
    effort: 'low',
    timeoutMs: 25000,
  })
  const stored = await step<Stored>($, 'store-intent', {
    call_id: id,
    status: answer.isAnswered ? 'ok' : answer.reason === 'aborted' ? 'timeout' : 'error',
    text: answer.isAnswered ? answer.text : '',
    model: config.model,
    language,
    // What writing it cost, so the record can say so exactly.
    usage: answer.isAnswered ? answer.usage : undefined,
  })
  const changedAt = await $.clock.now()
  await put(
    $,
    stored === null
      ? { ...entry, changedAt, status: 'error' }
      : {
          ...entry,
          changedAt,
          status: stored.status,
          intent: stored.intent,
          risk: stored.assessment.risk,
          checks: stored.assessment.checks,
          observed: stored.assessment.observed,
          uncovered: stored.assessment.uncovered,
        },
  )
}

export const register: Register = (on, options) => {
  config.command = String(options.command ?? 'anthouse')
  config.model = String(options.model ?? 'haiku')
  config.language = isLanguage(options.language) ? options.language : 'auto'
  heard = undefined

  on('session.start', async ($, e, next) => {
    // Registered once, in the language known now: under `auto` that is the
    // language of a resumed conversation, and English for a new one.
    const words = WORDS[await settle($)]
    await $.command.register({
      name: 'anthouse',
      description: words.commandDescription,
    })
    await $.command.register({
      name: 'anthouse-translate',
      description: words.translateCommandDescription,
    })
    await $.tool.register({
      name: 'check',
      description: words.toolDescription,
    })
    // A run that was under way when the module was last loaded is gone with it.
    isTranslating = false
    await update($, translation, (state): Translation =>
      state.phase === 'running' || state.phase === 'looking' ? { phase: 'idle' } : state,
    )

    return next(e)
  })

  // Self-check, so a person (or the agent) can see which part is not working
  // instead of guessing from an empty pane.
  on('tool.run', { tool: /^mcp__anthouse-explain__check$/ }, async $ => {
    const language = await settle($)
    const words = WORDS[language].check
    const lines: string[] = [
      words.command(config.command),
      words.model(config.model),
      words.language(config.language, language),
      words.trail(trail.slice(-12).join(' | ') || words.none),
    ]
    try {
      const ran = await $.process.run([config.command, '--version'], { timeoutMs: 15000 })
      lines.push(words.ran(ran.exitCode, ran.stdout.trim().slice(0, 80)))
      if (ran.stderr.trim() !== '') lines.push(words.stderr(ran.stderr.trim().slice(0, 200)))
    } catch (error) {
      lines.push(words.runFailed(String(error).slice(0, 200)))
    }
    try {
      // Recorded under its own session name so a self-check never shows up
      // among a real session's actions.
      const seenStep = await step<{ recorded: number }>($, 'observe', {
        session_id: 'anthouse-selfcheck',
        cwd: await $.session.cwd(),
        call_id: `check-${await $.clock.now()}`,
        tool: 'Read',
        input: { file_path: 'README.md' },
      })
      lines.push(words.recorded(seenStep === null ? null : seenStep.recorded))
    } catch (error) {
      lines.push(words.recordFailed(String(error).slice(0, 200)))
    }
    try {
      const answer = await $.model.complete({
        model: config.model,
        prompt: words.prompt,
        effort: 'low',
        timeoutMs: 20000,
      })
      lines.push(
        answer.isAnswered ? words.answered(answer.text.trim().slice(0, 40)) : words.unanswered(answer.reason),
      )
    } catch (error) {
      lines.push(words.modelFailed(String(error).slice(0, 200)))
    }

    return { result: lines.join('\n') }
  })

  on('command.run', { command: 'anthouse' }, async $ => {
    const words = WORDS[await settle($)]
    await $.ui.open({ id: PANE, title: words.paneTitle })

    return { text: words.commandDone }
  })

  // Translating from the prompt line: with a language it starts, without one it
  // only says what it would cost. The pane's button does the same.
  on('command.run', { command: 'anthouse-translate' }, async ($, e) => {
    const language = await settle($)
    const words = WORDS[language]
    const asked = (e.args ?? '').trim().toLowerCase().split(/\s+/)
    const wanted = asked.find(isLanguage)
    // "all": every session on record, for reading older sessions in the dashboard.
    const isEverySession = asked.includes('all')
    if (isTranslating) return { text: words.translateBusy }
    if (wanted !== undefined) {
      await $.ui.open({ id: PANE, title: words.paneTitle })
      await startTranslation($, wanted, isEverySession)

      return { text: words.translateCommandStarted(words.languageName[wanted]) }
    }
    const plan = await planTranslation($, isEverySession)
    if (plan === null) return { text: words.translateFailed }
    const lines = offerLines({ phase: 'offer', plan }, language).map(line => line.text)
    if (lines.length === 0) return { text: words.translateNone }

    return { text: [...lines, words.translateWhat, words.translateCommandHint].join('\n') }
  })

  // Read the verdict, pass it on untouched. Only a call the engine is about
  // to ask about gets an explanation, so nothing that would have run without
  // a prompt is slowed down or prompted because of this mod.
  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)
    const id = e.tool_use_id
    note(WORDS[tongue()].trail.verdict(e.tool, verdict.decision))
    if (verdict.decision === 'ask' && id !== undefined && !seen.has(id)) {
      seen.add(id)
      const { tool, input } = e
      $.clock.after(1, () => {
        void explain($, id, tool, input).catch(() => undefined)
      })
    }

    return verdict
  })

  // After a call ran, record what it did so the dashboard can compare it with
  // what was said. The result is passed on untouched.
  on('tool.call', async ($, e, next) => {
    const started = await $.clock.now()
    const ran = await next(e)
    note(WORDS[tongue()].trail.ran(String(e.tool), ran.deny !== undefined))
    if (ran.deny === undefined) {
      const { tool, tool_use_id: id, ...input } = e as unknown as Record<string, unknown>
      const isError = ran.isError === true
      $.clock.after(1, () => {
        void (async () => {
          const [sessionId, cwd, ended] = await Promise.all([
            $.session.id(),
            $.session.cwd(),
            $.clock.now(),
          ])
          await step($, 'observe', {
            session_id: sessionId,
            cwd,
            call_id: String(id),
            tool: String(tool),
            input,
            is_error: isError,
            duration_ms: ended - started,
          })
        })().catch(() => undefined)
      })
    }

    return ran
  })

  // The pane answers two questions for the request on screen. First, in plain
  // words, what is being asked. Then where that sits in the job: what the job
  // is, what was done before, what this step is for, and what comes next.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const list = await read($, entries)
    const chosen = await read($, open)
    const newest = list[list.length - 1]
    const shown = list.find(entry => entry.id === chosen) ?? newest
    // The pane's own words (its buttons, what it says when empty) are in the
    // language in force, which under `auto` and before anything was heard in
    // this load is the newest request's. A request's own words are in the
    // language it was explained in.
    const language: Language = config.language === 'auto' ? (heard ?? newest?.language ?? 'en') : config.language
    const frame = WORDS[language]
    const turning = await read($, translation)
    const telling = translationLine(turning, language)

    // Where the surface can draw vector art, the request is one drawing: a
    // sheet with the plain-words request, the flow as a connected timeline,
    // and what approving allows. Earlier requests stay real buttons below it.
    if (e.surface !== 'terminal') {
      const { Box, Text, Button, Svg } = $.ui.resolve(e)
      const offers = turning.phase === 'offer' ? offerLines(turning, language) : []
      // Translating is offered whatever the pane shows: the sentences are in the record, not here.
      const translateButton =
        turning.phase === 'running' ? (
          turning.isStopping === true ? null : (
            <Button
              key="translate-stop"
              plain
              onPress={async () => {
                isStopAsked = true
                await update($, translation, state => ({ ...state, isStopping: true }))
              }}
            >
              {frame.translateStop}
            </Button>
          )
        ) : turning.phase === 'offer' || turning.phase === 'looking' ? null : (
          <Button key="translate" plain onPress={() => offerTranslation($)}>
            {frame.translate}
          </Button>
        )
      const translateOffer =
        turning.phase !== 'offer' ? null : (
          <Box flexDirection="column" gap="sm">
            {offers.map(offer => (
              <Box key={offer.target} flexDirection="column">
                <Text>{offer.text}</Text>
                <Box flexDirection="row" gap={1}>
                  <Button key={`translate-${offer.target}`} onPress={() => startTranslation($, offer.target)}>
                    {frame.translateStart(frame.languageName[offer.target])}
                  </Button>
                </Box>
              </Box>
            ))}
            <Text dimColor size="caption">
              {frame.translateWhat} {frame.translateEvery}
            </Text>
            <Box flexDirection="row" gap={1}>
              <Button key="translate-close" plain onPress={() => update($, translation, () => ({ phase: 'idle' as const }))}>
                {frame.translateClose}
              </Button>
            </Box>
          </Box>
        )
      if (newest === undefined || shown === undefined) {
        return (
          <Box flexDirection="column" padding="sm" gap="sm">
            <Text dimColor>{frame.empty}</Text>
            <Box flexDirection="row" gap={1} alignItems="center">
              {translateButton}
            </Box>
            {translateOffer}
            {telling !== '' && <Text dimColor>{telling}</Text>}
          </Box>
        )
      }
      const columns = (e.props as { bodyColumns?: number }).bodyColumns ?? 56
      const width = columns * 8 - 16
      // Slide in only just after the request arrived or its explanation landed:
      // this hook runs again on every scroll, and must then answer the very
      // same drawing or the pane flashes.
      const changed = shown.changedAt ?? shown.at
      const animate = Date.now() - changed < 1200
      const art = drawRequest(shown, { width, isNewest: shown.id === newest.id, animate })
      const index = list.findIndex(entry => entry.id === shown.id)
      const older = list[index - 1]
      const newer = list[index + 1]
      const hasSeveral = list.length > 1
      const said = await read($, dash)

      return (
        <Box flexDirection="column" padding="sm" gap="sm">
          {hasSeveral && (
            <Box flexDirection="row" gap={1} alignItems="center">
              {older !== undefined && (
                <Button key="older" onPress={() => show($, older.id)}>
                  {frame.older}
                </Button>
              )}
              {newer !== undefined && (
                <Button key="newer" onPress={() => show($, newer.id === newest.id ? '' : newer.id)}>
                  {frame.newer}
                </Button>
              )}
              {newer !== undefined && newer.id !== newest.id && (
                <Button key="latest" plain onPress={() => show($, '')}>
                  {frame.latest}
                </Button>
              )}
              <Text dimColor size="caption">
                {index + 1} / {list.length}
              </Text>
            </Box>
          )}
          <Svg source={art.source} alt={art.alt} />
          <Box flexDirection="row" gap={1} alignItems="center">
            <Button key="dashboard" onPress={() => openDashboard($, shown.id, language)}>
              {frame.dashboard}
            </Button>
            {translateButton}
          </Box>
          {said !== '' && <Text dimColor>{said}</Text>}
          {translateOffer}
          {telling !== '' && <Text dimColor>{telling}</Text>}
        </Box>
      )
    }

    // The terminal draws the same content with text alone.
    const { Box, Text, Button } = $.ui.resolve(e)

    if (newest === undefined || shown === undefined) {
      return (
        <Box flexDirection="column" padding="sm">
          <Text dimColor>{frame.empty}</Text>
          {telling !== '' && <Text dimColor>{telling}</Text>}
        </Box>
      )
    }

    const one = shown
    const intent = one.intent
    const words = WORDS[one.language]
    // A calm call carries no word at all; only the ones worth a second look do.
    const word = words.riskWord[one.risk]
    const others = [...list].reverse().filter(entry => entry.id !== one.id).slice(0, 5)
    const seenLine = (seen: Seen) => `${words.op[seen.op] ?? seen.op} ${seen.target}`
    // One row of the flow: a dot, a short tag, and the sentence.
    const row = (tag: string, text: string, isNow = false) => (
      <Box flexDirection="row" gap={1}>
        <Text color={isNow ? 'claude' : 'inactive'}>{isNow ? '●' : '○'}</Text>
        <Text color={isNow ? 'claude' : undefined} dimColor={!isNow} weight={isNow ? 'bold' : 'regular'}>
          {tag}
        </Text>
        <Text weight={isNow ? 'semibold' : 'regular'} dimColor={!isNow}>
          {text}
        </Text>
      </Box>
    )

    return (
      <Box flexDirection="column" padding="sm" gap="sm">
        <Box flexDirection="column" borderStyle="round" borderColor="claude" paddingX={1}>
          <Text color="claude" weight="bold" size="caption">
            {one.id === newest.id ? words.thisRequest : words.requestAt(clock(one.at))}
            {word === '' ? '' : ` · ${word}`}
          </Text>
          <Text weight="semibold" size="heading">
            {intent?.headline ?? (one.status === 'working' ? words.working : one.summary)}
          </Text>
          <Text mono dimColor wrap="truncate-end">
            {one.tool} · {one.summary}
          </Text>
        </Box>

        {words.status[one.status] !== '' && one.status !== 'working' && <Text dimColor>{words.status[one.status]}</Text>}

        {intent !== null && (
          <Box flexDirection="column">
            <Text dimColor size="caption">
              {words.flow}
            </Text>
            {intent.task !== '' && row(words.goal, intent.task)}
            {intent.before.map(step => row(words.before, step))}
            {row(words.now, intent.goal, true)}
            {intent.future_use !== '' && row(words.next, intent.future_use)}
          </Box>
        )}

        {intent !== null && intent.enables !== '' && (
          <Box flexDirection="column">
            <Text dimColor size="caption">
              {words.ifApproved}
            </Text>
            <Text>{intent.enables}</Text>
          </Box>
        )}

        {(one.risk !== 'low' || one.uncovered.length > 0) && (
          <Box flexDirection="column">
            <Text weight="bold" color={RISK_COLOR[one.risk]} size="caption">
              {word === '' ? words.review : word}
            </Text>
            {one.checks.map(check => (
              <Text color={RISK_COLOR[one.risk]}>{check}</Text>
            ))}
            {intent !== null && intent.risk_reason !== '' && <Text dimColor>{intent.risk_reason}</Text>}
            {one.uncovered.length > 0 && (
              <Text color="error">
                {words.notInExplanation} · {one.uncovered.slice(0, 3).map(seenLine).join(', ')}
              </Text>
            )}
          </Box>
        )}

        {telling !== '' && <Text dimColor>{telling}</Text>}

        {others.length > 0 && (
          <Box flexDirection="column">
            <Text dimColor size="caption">
              {frame.earlier}
            </Text>
            {others.map(entry => (
              <Button
                key={entry.id}
                plain
                onPress={() => show($, entry.id === newest.id ? '' : entry.id)}
              >
                <Text color={RISK_COLOR[entry.risk]}>○ </Text>
                <Text dimColor>{entry.intent?.headline ?? entry.summary}</Text>
                <Text dimColor size="caption">
                  {' '}
                  {clock(entry.at)}
                </Text>
              </Button>
            ))}
          </Box>
        )}

      </Box>
    )
  })
}

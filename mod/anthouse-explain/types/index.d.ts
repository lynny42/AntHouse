export type Target = { path_or_glob: string; op: string; why: string }

export type Seen = { op: string; target: string; kind: string }

export type Intent = {
  // The request in plain words; the job it belongs to; what was done before it.
  headline: string
  task: string
  before: string[]
  goal: string
  action_summary: string
  enables: string
  future_use: string
  risk_reason: string
  expected_targets: Target[]
  explainer_confidence: string
}

export type Entry = {
  id: string
  tool: string
  summary: string
  // The language the request was explained in ('ko' or 'en'): its sheet is
  // drawn in that language whatever the setting is by the time it is shown.
  language: 'ko' | 'en'
  at: number
  // When the entry last changed on screen; the drawing slides in only just after.
  changedAt?: number
  // working: the explanation is being written; static: only the checks read
  // from the input are shown; unavailable: the anthouse command did not answer.
  status: 'working' | 'ok' | 'static' | 'timeout' | 'error' | 'unavailable'
  risk: 'low' | 'medium' | 'high'
  checks: string[]
  observed: Seen[]
  uncovered: Seen[]
  intent: Intent | null
}

// What translating a session's explanations is expected to cost, per language to translate into.
export type TranslationPlan = { sentences: number; requests: number; input: number; output: number }

// Where the translation of the session's stored explanations stands.
// idle: nothing to say. looking: counting what there is. offer: the counts and
// expected cost are on show, nothing has been spent. running: requests are
// going out. done: finished or stopped, with what was really spent.
export type Translation = {
  phase: 'idle' | 'looking' | 'offer' | 'running' | 'done' | 'none' | 'failed'
  plan?: { ko: TranslationPlan; en: TranslationPlan }
  target?: 'ko' | 'en'
  total?: number
  translated?: number
  left?: number
  input?: number
  output?: number
  isStopping?: boolean
  isStopped?: boolean
}

declare module 'claude-code' {
  interface PluginState {
    // entries: the explained calls, oldest first (shape tag `entries-4`: an
    // entry carries its language). open: the id of the entry being shown, or
    // '' for the newest.
    // dash: what the last press of "open in dashboard" came to, '' for nothing.
    // translation: where translating the session's stored explanations stands.
    'anthouse-explain': { entries: Shaped<Entry[]>; open: string; dash: string; translation: Translation }
  }
}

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

declare module 'claude-code' {
  interface PluginState {
    // entries: the explained calls, oldest first (shape tag `entries-4`: an
    // entry carries its language). open: the id of the entry being shown, or
    // '' for the newest.
    // dash: what the last press of "open in dashboard" came to, '' for nothing.
    'anthouse-explain': { entries: Shaped<Entry[]>; open: string; dash: string }
  }
}

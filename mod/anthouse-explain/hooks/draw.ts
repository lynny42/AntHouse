// Draws one request as a single SVG: a header with a status pill, a tinted
// card that says in plain words what is being asked, the flow of the job as a
// connected timeline (goal, steps already done, now, next), what approving
// allows, and anything that needs a second look.
//
// Pure: text in, markup out. Everything that comes from a call or from the
// model is escaped before it is placed, and long text is wrapped here because
// SVG text does not wrap by itself.
//
// A sheet is drawn in the language its entry was explained in: the labels come
// from `words.ts`, and the text is measured and wrapped the way that language
// needs (see `Setting`).

import type { Entry, Seen } from '../types'

import { WORDS } from './words'
import type { Language } from './words'

export type Drawing = { source: string; alt: string; width: number; height: number }

const TONE = { low: 'calm', medium: 'warn', high: 'crit' } as const

const FONT = `-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Apple SD Gothic Neo', 'Malgun Gothic', 'Noto Sans KR', sans-serif`
const MONO = `ui-monospace, 'SFMono-Regular', 'Cascadia Mono', Menlo, Consolas, monospace`

// Light values first; the dark block repaints the same roles.
const STYLE = `
  .ink{fill:#1f1e1d}.ink2{fill:#5b5954}.mute{fill:#8a8780}.brand{fill:#c8643f}
  .card{fill:#fbeee7}.soft{fill:#f3f1ec}.line{stroke:#dcd9d1}.hair{stroke:#e6e3dc}
  .rail{stroke:#d9d5cc}.node{fill:#eceae4}.nodeInk{stroke:#6b6862}.bg{fill:#ffffff}
  .brandFill{fill:#d97757}.brandStroke{stroke:#d97757}.onBrand{fill:#ffffff}
  .calmPill{fill:#eceae4}.calmText{fill:#5b5954}
  .warnPill{fill:#fdf0d2}.warnText{fill:#8a5a00}.warnBox{fill:#fff7e3}.warnStroke{stroke:#ecc66a}
  .critPill{fill:#fbe3e0}.critText{fill:#a32a1f}.critBox{fill:#fdf0ee}.critStroke{stroke:#eaa9a1}
  .okText{fill:#2f7a4f}
  text{font-family:${FONT}}
  .mono{font-family:${MONO}}
  @media (prefers-color-scheme: dark){
    .ink{fill:#f1efe9}.ink2{fill:#c5c2b9}.mute{fill:#8f8c84}.brand{fill:#eb9372}
    .card{fill:#3a261d}.soft{fill:#2b2a27}.line{stroke:#3d3b37}.hair{stroke:#35332f}
    .rail{stroke:#45423d}.node{fill:#34322e}.nodeInk{stroke:#c5c2b9}.bg{fill:#1f1e1c}
    .calmPill{fill:#34322e}.calmText{fill:#c5c2b9}
    .warnPill{fill:#43330f}.warnText{fill:#f2c75c}.warnBox{fill:#2e2510}.warnStroke{stroke:#6d5516}
    .critPill{fill:#4a1d18}.critText{fill:#f3a096}.critBox{fill:#331715}.critStroke{stroke:#7a332b}
    .okText{fill:#74c797}
  }
  .enter{animation:slide .28s cubic-bezier(.2,.8,.2,1) both}
  .halo{opacity:.22}
  .wait{animation:blink 1.2s ease-in-out infinite}
  @keyframes slide{from{opacity:0;transform:translateX(18px)}to{opacity:1;transform:none}}
  @keyframes blink{0%,100%{opacity:.9}50%{opacity:.35}}
  @media (prefers-reduced-motion: reduce){.enter,.wait{animation:none}}
`

export function escapeXml(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// How a run of text is set: the language of its sheet, and whether its weight
// is a bold one. Left out, text is measured as on a Korean sheet.
export type Setting = { language: Language; bold?: boolean }

// A rough advance width, in em: the table the Korean sheet was laid out with.
// Its Latin widths are one figure for most letters, which is close enough for
// the odd Latin word in a Korean sentence.
function advance(ch: string): number {
  const code = ch.codePointAt(0) ?? 0
  if (code >= 0x1100 && (code <= 0x11ff || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xff00 && code <= 0xff60))) return 0.96
  if (ch === ' ') return 0.3
  if ('ilI.,:;|!\'`'.includes(ch)) return 0.3
  if ('mwMW@'.includes(ch)) return 0.86
  if (ch >= 'A' && ch <= 'Z') return 0.68
  if (ch >= '0' && ch <= '9') return 0.58
  return 0.54
}

// For an English sheet, where every line is Latin, each glyph has its own
// width: Segoe UI's at its bold weight, in em, rounded up (measured in
// Chrome). Regular text is narrower than that, so it has room to spare for a
// face that runs wider than Segoe UI; text in a bold weight is given BOLD more
// for the same reason.
const LATIN: Record<string, number> = {
  ' ': 0.28, a: 0.54, b: 0.63, c: 0.48, d: 0.62, e: 0.55, f: 0.39, g: 0.62, h: 0.61, i: 0.29, j: 0.3, k: 0.56,
  l: 0.29, m: 0.92, n: 0.61, o: 0.62, p: 0.63, q: 0.62, r: 0.4, s: 0.44, t: 0.39, u: 0.61, v: 0.55, w: 0.8,
  x: 0.56, y: 0.54, z: 0.48, A: 0.71, B: 0.65, C: 0.6, D: 0.74, E: 0.54, F: 0.52, G: 0.72, H: 0.77, I: 0.32,
  J: 0.43, K: 0.65, L: 0.52, M: 0.96, N: 0.79, O: 0.76, P: 0.62, Q: 0.76, R: 0.66, S: 0.57, T: 0.61, U: 0.73,
  V: 0.67, W: 1.01, X: 0.66, Y: 0.61, Z: 0.61, '.': 0.28, ',': 0.28, ':': 0.28, ';': 0.28, '|': 0.33,
  '!': 0.33, "'": 0.3, '`': 0.32, '-': 0.41, _: 0.42, '/': 0.45, '\\': 0.44, '(': 0.37, ')': 0.37, '[': 0.37,
  ']': 0.37, '{': 0.37, '}': 0.37, '"': 0.5, '@': 0.96, '#': 0.6, $: 0.58, '%': 0.87, '&': 0.85, '*': 0.46,
  '+': 0.71, '=': 0.71, '<': 0.71, '>': 0.71, '?': 0.45, '~': 0.71, '^': 0.71, '…': 0.92, '·': 0.28,
  '‘': 0.3, '’': 0.3, '“': 0.5, '”': 0.5, '–': 0.5, '‹': 0.35, '›': 0.35,
}
const BOLD = 1.05

function advanceLatin(ch: string): number {
  const known = LATIN[ch]
  if (known !== undefined) return known
  if (ch >= '0' && ch <= '9') return 0.58
  // Hangul and the other full-width scripts fill the em; anything else not
  // listed (an accented letter, an arrow, a dash) is taken as a wide letter.
  return advance(ch) > 0.9 || (ch.codePointAt(0) ?? 0) > 0x2000 ? 1 : 0.64
}

export function measure(text: string, size: number, set?: Setting): number {
  let em = 0
  if (set === undefined || set.language === 'ko') {
    for (const ch of text) em += advance(ch)
    return em * size
  }
  for (const ch of text) em += advanceLatin(ch)
  return em * size * (set.bold === true ? BOLD : 1)
}

// Break text into at most `maxLines` lines no wider than `width`, at spaces
// where it can; the last line ends in an ellipsis when text is left over.
// On an English sheet the ellipsis never cuts a word in half either: the last
// line gives up whole words to make room for it.
export function wrap(text: string, width: number, size: number, maxLines: number, set?: Setting): string[] {
  const lines: string[] = []
  let line = ''
  const push = () => {
    lines.push(line.trimEnd())
    line = ''
  }
  for (const word of text.trim().split(/\s+/)) {
    const candidate = line === '' ? word : `${line} ${word}`
    if (measure(candidate, size, set) <= width) {
      line = candidate
      continue
    }
    if (line !== '') push()
    line = word
    // A single word wider than the line is cut by characters.
    while (measure(line, size, set) > width) {
      let cut = ''
      for (const ch of line) {
        if (measure(cut + ch, size, set) > width) break
        cut += ch
      }
      if (cut === '') break
      lines.push(cut)
      line = line.slice(cut.length)
    }
  }
  if (line !== '') push()
  if (lines.length <= maxLines) return lines
  const kept = lines.slice(0, maxLines)
  let last = kept[maxLines - 1] ?? ''
  if (set !== undefined && set.language !== 'ko') {
    // Whole words first; only a line that is one long word loses characters.
    while (measure(`${last}…`, size, set) > width && last.includes(' ')) {
      last = last.slice(0, last.lastIndexOf(' ')).trimEnd()
    }
    last = last.replace(/[\s.,;:!?(\[-]+$/, '')
  }
  while (last !== '' && measure(`${last}…`, size, set) > width) last = last.slice(0, -1)
  kept[maxLines - 1] = `${last}…`
  return kept
}

// Width of text set in the monospace face: Latin cells are 0.62em, but Korean
// falls back to a full-width face, so it is counted as such.
export function measureMono(text: string, size: number): number {
  let em = 0
  for (const ch of text) em += advance(ch) > 0.9 ? 1 : 0.62
  return em * size
}

function fit(text: string, width: number, size: number): string {
  if (measureMono(text, size) <= width) return text
  let cut = text
  while (cut !== '' && measureMono(`${cut}…`, size) > width) cut = cut.slice(0, -1)

  return `${cut.trimEnd()}…`
}

function clock(at: number): string {
  const d = new Date(at)
  const two = (n: number) => String(n).padStart(2, '0')

  return `${two(d.getHours())}:${two(d.getMinutes())}`
}

function seenLine(one: Seen, language: Language): string {
  return `${WORDS[language].op[one.op] ?? one.op} ${one.target}`
}

type Row = { kind: 'goal' | 'done' | 'now' | 'next'; tag: string; lines: string[] }

// The phrase that says approving changes nothing, in either language: it is
// what the model writes, so a sheet may hold either whatever its labels are in.
const NOTHING = [WORDS.ko.nothingChanges, WORDS.en.nothingChanges]

// `animate` slides the content in. It is asked for only just after a request
// arrives or changes: the pane is drawn again on every scroll, and a drawing
// that animated each time would flash.
export function drawRequest(
  entry: Entry,
  options: { width: number; isNewest: boolean; animate?: boolean },
): Drawing {
  // The drawing brings its own sheet, so it reads the same whatever is behind it.
  const OUTER = Math.max(300, Math.min(580, Math.round(options.width)))
  const INSET = 14
  const W = OUTER - INSET * 2
  const intent = entry.intent
  const language = entry.language
  const words = WORDS[language]
  const plain: Setting = { language }
  const bold: Setting = { language, bold: true }
  const out: string[] = []
  let y = 0
  const t = (x: number, yy: number, cls: string, size: number, weight: number, text: string, extra = '') =>
    out.push(`<text x="${x}" y="${yy}" class="${cls}" font-size="${size}" font-weight="${weight}" ${extra}>${escapeXml(text)}</text>`)

  // ---- header: what this panel is, and the state of the request -------------
  const pill = { text: words.pill[entry.risk], tone: TONE[entry.risk] }
  const pillW = Math.round(measure(pill.text, 11.5, bold) + 20)
  out.push(`<circle cx="6" cy="12" r="4.5" class="brandFill"/>`)
  t(18, 16, 'ink2', 12, 600, options.isNewest ? words.header : words.requestAt(clock(entry.at)))
  out.push(`<rect x="${W - pillW}" y="1" width="${pillW}" height="22" rx="11" class="${pill.tone}Pill"/>`)
  t(W - pillW / 2, 16, `${pill.tone}Text`, 11.5, 700, pill.text, 'text-anchor="middle"')
  y = 36

  // ---- the request, in plain words ------------------------------------------
  const headline =
    intent?.headline ?? (entry.status === 'working' ? words.working : entry.summary)
  const headLines = wrap(headline, W - 32, 17, 3, bold)
  const cardH = 16 + 16 + headLines.length * 24 + 8 + 26 + 14
  out.push(`<rect x="0" y="${y}" width="${W}" height="${cardH}" rx="14" class="card"/>`)
  t(16, y + 24, 'brand', 11, 700, words.thisRequest, 'letter-spacing="0.4"')
  const headClass = entry.status === 'working' ? 'ink wait' : 'ink'
  headLines.forEach((line, i) => t(16, y + 50 + i * 24, headClass, 17, 650, line))
  const chipY = y + 32 + headLines.length * 24 + 8
  out.push(`<rect x="16" y="${chipY}" width="${W - 32}" height="26" rx="7" class="bg" opacity="0.7"/>`)
  t(26, chipY + 17, 'ink2 mono', 11.5, 500, fit(`${entry.tool} · ${entry.summary}`, W - 52, 11.5))
  y += cardH + 18

  // ---- the flow of the job --------------------------------------------------
  if (intent !== null) {
    const rows: Row[] = []
    const textW = W - 34 - 10
    if (intent.task !== '') rows.push({ kind: 'goal', tag: words.goal, lines: wrap(intent.task, textW, 13, 2, plain) })
    for (const step of intent.before.slice(0, 5)) rows.push({ kind: 'done', tag: '', lines: wrap(step, textW, 13, 2, plain) })
    rows.push({ kind: 'now', tag: words.now, lines: wrap(intent.goal, textW - 12, 13.5, 3, bold) })
    if (intent.future_use !== '') rows.push({ kind: 'next', tag: words.next, lines: wrap(intent.future_use, textW, 13, 2, plain) })

    t(0, y + 4, 'mute', 11, 600, words.flow, 'letter-spacing="0.3"')
    y += 20
    const X = 12
    const marks: { kind: Row['kind']; cy: number }[] = []
    const body: string[] = []
    for (const row of rows) {
      const isNow = row.kind === 'now'
      const tagH = row.tag === '' ? 0 : 15
      const lineH = isNow ? 20 : 19
      const h = (isNow ? 10 : 0) + tagH + row.lines.length * lineH + (isNow ? 10 : 0)
      const top = y
      const cy = top + (isNow ? 10 : 0) + (row.tag === '' ? 9 : 8)
      marks.push({ kind: row.kind, cy })
      if (isNow) body.push(`<rect x="26" y="${top}" width="${W - 26}" height="${h}" rx="10" class="card"/>`)
      const tx = isNow ? 38 : 30
      let ty = top + (isNow ? 10 : 0)
      if (row.tag !== '') {
        const cls = isNow ? 'brand' : 'mute'
        body.push(`<text x="${tx}" y="${ty + 11}" class="${cls}" font-size="11" font-weight="700">${escapeXml(row.tag)}</text>`)
        ty += tagH
      }
      const cls = isNow ? 'ink' : row.kind === 'next' ? 'mute' : 'ink2'
      row.lines.forEach((line, i) =>
        body.push(`<text x="${tx}" y="${ty + 14 + i * lineH}" class="${cls}" font-size="${isNow ? 13.5 : 13}" font-weight="${isNow ? 650 : 450}">${escapeXml(line)}</text>`),
      )
      y += h + 10
    }
    // The rail: solid through what is done, dashed toward what is not yet.
    const now = marks.find(m => m.kind === 'now')
    const first = marks[0]
    const last = marks[marks.length - 1]
    if (first && now && now.cy > first.cy) out.push(`<line x1="${X}" y1="${first.cy}" x2="${X}" y2="${now.cy}" class="rail" stroke-width="2"/>`)
    if (now && last && last.cy > now.cy) out.push(`<line x1="${X}" y1="${now.cy}" x2="${X}" y2="${last.cy}" class="rail" stroke-width="2" stroke-dasharray="3 4"/>`)
    out.push(...body)
    for (const mark of marks) {
      if (mark.kind === 'now') {
        out.push(`<circle cx="${X}" cy="${mark.cy}" r="11" class="brandFill halo"/>`)
        out.push(`<circle cx="${X}" cy="${mark.cy}" r="7.5" class="brandFill"/><circle cx="${X}" cy="${mark.cy}" r="2.6" class="onBrand"/>`)
      } else if (mark.kind === 'done') {
        out.push(`<circle cx="${X}" cy="${mark.cy}" r="7.5" class="node"/>`)
        out.push(`<path d="M${X - 3.4} ${mark.cy + 0.2}l2.3 2.4 4.4-5" fill="none" class="nodeInk" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`)
      } else if (mark.kind === 'goal') {
        out.push(`<circle cx="${X}" cy="${mark.cy}" r="7" class="bg nodeInk" stroke-width="1.6"/><circle cx="${X}" cy="${mark.cy}" r="2.4" class="ink2"/>`)
      } else {
        out.push(`<circle cx="${X}" cy="${mark.cy}" r="6.5" class="bg rail" stroke-width="1.6" stroke-dasharray="2.5 2.5"/>`)
      }
    }
    y += 6
  } else if (entry.status === 'working') {
    // Placeholder bars while the explanation is being written.
    for (const [i, w] of [0.82, 0.64, 0.74].entries()) {
      out.push(`<rect x="0" y="${y + i * 22}" width="${Math.round(W * w)}" height="12" rx="6" class="soft wait"/>`)
    }
    y += 74
  } else {
    const noteLines = wrap(words.note[entry.status] ?? '', W, 12.5, 3, plain)
    noteLines.forEach((line, i) => t(0, y + 12 + i * 18, 'mute', 12.5, 450, line))
    // Room for two lines, as the Korean notes take at most; more only when a
    // narrow pane makes a note run to a third.
    y += 44 + Math.max(0, noteLines.length - 2) * 18
  }

  // ---- what approving allows ------------------------------------------------
  if (intent !== null && intent.enables !== '') {
    const lines = wrap(intent.enables, W - 60, 13, 3, plain)
    // The phrase is the explainer's word: the check mark is drawn only while what the input
    // itself shows agrees with it (nothing written, deleted or connected to).
    const changes = entry.observed.some(one => one.op === 'write' || one.op === 'delete' || one.op === 'network')
    const isNothing = !changes && NOTHING.some(phrase => intent.enables.includes(phrase))
    const h = 14 + 15 + lines.length * 19 + 12
    out.push(`<rect x="0.5" y="${y + 0.5}" width="${W - 1}" height="${h}" rx="12" class="bg hair" stroke-width="1"/>`)
    out.push(`<circle cx="24" cy="${y + 26}" r="12" class="soft"/>`)
    out.push(
      isNothing
        ? `<path d="M19 ${y + 26.4}l3.4 3.5 6.2-7.2" fill="none" stroke="#2f7a4f" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>`
        : `<path d="M20.5 ${y + 25}v-2.2a3.5 3.5 0 0 1 6.6-1.5M19.5 ${y + 25}h9v6.5h-9z" fill="none" class="nodeInk" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`,
    )
    t(46, y + 22, 'mute', 11, 700, words.ifApproved)
    lines.forEach((line, i) => t(46, y + 41 + i * 19, isNothing ? 'okText' : 'ink', 13, isNothing ? 600 : 500, line))
    y += h + 12
  }

  // ---- anything that needs a second look ------------------------------------
  const reasons = [...entry.checks]
  if (intent !== null && intent.risk_reason !== '' && entry.risk !== 'low') reasons.push(intent.risk_reason)
  if (entry.risk !== 'low' || entry.uncovered.length > 0) {
    const tone = entry.risk === 'high' || entry.uncovered.length > 0 ? 'crit' : 'warn'
    const lines = reasons.slice(0, 4).flatMap(reason => wrap(reason, W - 46, 12.5, 2, plain).map((line, i) => ({ line, isFirst: i === 0 })))
    const missing = entry.uncovered.slice(0, 3).map(one => seenLine(one, language))
    const h = 14 + 22 + lines.length * 18 + (missing.length > 0 ? 22 + missing.length * 24 : 0) + 10
    out.push(`<rect x="0.5" y="${y + 0.5}" width="${W - 1}" height="${h}" rx="12" class="${tone}Box ${tone}Stroke" stroke-width="1"/>`)
    out.push(`<path d="M22 ${y + 15}l7 12.5h-14z" fill="none" class="${tone}Stroke" stroke-width="1.6" stroke-linejoin="round"/><path d="M22 ${y + 20}v3.6M22 ${y + 25.6}v.2" class="${tone}Stroke" stroke-width="1.6" stroke-linecap="round"/>`)
    t(38, y + 25, `${tone}Text`, 12, 700, words.riskTitle[entry.risk])
    let ly = y + 36
    for (const { line, isFirst } of lines) {
      if (isFirst) out.push(`<circle cx="21" cy="${ly + 9}" r="1.8" class="${tone}Text"/>`)
      t(32, ly + 13, 'ink', 12.5, 450, line)
      ly += 18
    }
    if (missing.length > 0) {
      t(16, ly + 16, `${tone}Text`, 11, 700, words.notCovered)
      ly += 22
      for (const item of missing) {
        const shown = fit(item, W - 52, 11.5)
        const chipW = Math.min(W - 32, Math.ceil(measureMono(shown, 11.5) + 20))
        out.push(`<rect x="16" y="${ly}" width="${chipW}" height="20" rx="6" class="bg ${tone}Stroke" stroke-width="1"/>`)
        t(25, ly + 14, `${tone}Text mono`, 11.5, 500, shown)
        ly += 24
      }
    }
    y += h + 12
  }

  const height = Math.ceil(y) + INSET * 2 - 8
  const altParts = [headline]
  if (intent !== null) {
    if (intent.task !== '') altParts.push(`${words.goal}: ${intent.task}`)
    for (const step of intent.before) altParts.push(`${words.before}: ${step}`)
    altParts.push(`${words.now}: ${intent.goal}`)
    if (intent.future_use !== '') altParts.push(`${words.next}: ${intent.future_use}`)
    if (intent.enables !== '') altParts.push(`${words.ifApproved}: ${intent.enables}`)
  }
  if (entry.risk !== 'low') altParts.push(`${pill.text}: ${reasons.join(' ')}`)
  if (entry.uncovered.length > 0) altParts.push(`${words.notCoveredAlt}: ${entry.uncovered.map(one => seenLine(one, language)).join(', ')}`)

  return {
    width: OUTER,
    height,
    alt: altParts.join('. '),
    source:
      `<svg xmlns="http://www.w3.org/2000/svg" width="${OUTER}" height="${height}" viewBox="0 0 ${OUTER} ${height}">` +
      `<style>${STYLE}</style>` +
      `<rect x="0.5" y="0.5" width="${OUTER - 1}" height="${height - 1}" rx="16" class="bg hair" stroke-width="1"/>` +
      `<g transform="translate(${INSET} ${INSET})"><g${options.animate === true ? ' class="enter"' : ''}>${out.join('')}</g></g></svg>`,
  }
}

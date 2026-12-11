// Every word the mod shows, in Korean and in English, under the same keys.
//
// Pure: no engine, no state. The explanation itself is written by the model in
// the language the `anthouse` command is asked for; this is only the frame
// around it. The English terms are the ones the dashboard and the README use.

export type Language = 'ko' | 'en'

const ko = {
  paneTitle: '권한 요청 해석',
  op: { read: '읽기', write: '쓰기', delete: '삭제', exec: '실행', network: '접속' } as Record<string, string>,

  // The sheet.
  header: '권한 요청',
  requestAt: (time: string) => `${time} 요청`,
  pill: { low: '확인 요청', medium: '주의', high: '위험' },
  thisRequest: '지금 요청',
  working: '무슨 요청인지 살펴보는 중…',
  flow: '작업 흐름',
  goal: '목표',
  before: '앞서',
  now: '지금',
  next: '다음',
  ifApproved: '허용하면',
  // What the model is told to write when approving changes nothing.
  nothingChanges: '바뀌는 것 없음',
  riskTitle: { low: '확인할 점', medium: '주의할 점', high: '위험한 점' },
  notCovered: 'AI 설명에 빠진 대상',
  notCoveredAlt: '설명에 빠진 대상',
  note: {
    static: '이 종류의 호출은 AI 설명 없이, 입력에서 확인한 것만 보여 줍니다.',
    timeout: 'AI 설명이 제때 오지 않았습니다.',
    error: 'AI 설명을 읽지 못했습니다.',
    unavailable: 'anthouse 명령을 실행하지 못했습니다. 설정의 명령 경로를 확인해 주세요.',
  } as Record<string, string>,

  // Around the sheet.
  empty: '승인을 물어보는 요청이 생기면, 그게 무슨 일인지 여기에 풀어서 보여 줍니다.',
  older: '‹ 이전 요청',
  newer: '다음 요청 ›',
  latest: '최신으로',
  dashboard: '대시보드에서 자세히 보기 ↗',
  dashOpening: '대시보드를 여는 중…',
  dashFailed: '대시보드를 열지 못했습니다. 터미널에서 anthouse dashboard 를 실행해 보세요.',
  dashOpened: '브라우저에서 대시보드를 열었습니다.',
  dashAddress: (url: string) => `브라우저를 열지 못했습니다. 이 주소를 직접 여세요: ${url}`,

  // The same explanations in the other language, for the dashboard.
  languageName: { ko: '한국어', en: '영어' } as Record<Language, string>,
  translate: '설명 번역…',
  translateLooking: '번역할 문장을 세는 중…',
  translateNone: '이 세션의 설명에는 번역할 문장이 없습니다.',
  translateFailed: 'anthouse 명령에서 번역할 문장을 받지 못했습니다.',
  translateOffer: (from: string, to: string, sentences: string, requests: string, tokens: string, model: string) =>
    `${from} 문장 ${sentences}개를 ${to}로: 모델(${model}) 요청 약 ${requests}번, 약 ${tokens} 토큰 예상`,
  translateWhat: '이미 가려진 채 저장된 설명 문장만 모델로 보냅니다. 판정과 위험도는 바뀌지 않습니다.',
  translateStart: (to: string) => `${to}로 번역`,
  translateClose: '닫기',
  translateStop: '중지',
  translateRunning: (to: string, done: string, total: string) => `${to}로 번역 중… ${done} / ${total} 문장`,
  translateStopping: '진행 중인 요청까지만 하고 멈춥니다…',
  translateDone: (to: string, done: string, input: string, output: string) =>
    `${to}로 ${done}문장을 번역했습니다 (입력 ${input} · 출력 ${output} 토큰). 대시보드를 새로 고치면 보입니다.`,
  translateLeft: (left: string) => ` ${left}문장은 번역하지 못해 원문으로 남았습니다.`,
  translateStopped: ' 중간에 멈췄습니다. 다시 누르면 남은 것부터 이어집니다.',

  // The terminal's text version.
  riskWord: { low: '', medium: '주의', high: '위험' },
  review: '확인',
  status: {
    working: '살펴보는 중…',
    ok: '',
    static: '설명 없이, 입력에서 확인한 것만 보여 줍니다',
    timeout: '설명이 제때 오지 않았습니다',
    error: '설명을 읽지 못했습니다',
    unavailable: 'anthouse 명령을 실행하지 못했습니다',
  },
  notInExplanation: '설명에 없는 대상',
  earlier: '이전 요청',

  // The command and the self-check tool.
  commandDescription: '권한 요청 해석 패널을 엽니다',
  commandDone: '권한 요청 해석 패널을 열었습니다.',
  translateCommandDescription: '저장된 설명을 다른 언어로 번역합니다: en 또는 ko, 모든 세션은 all. 언어를 안 붙이면 예상 비용만 알려 줍니다.',
  translateCommandStarted: (to: string) => `${to}로 번역을 시작했습니다. 진행 상황은 권한 요청 해석 패널에 나옵니다.`,
  translateCommandHint: '시작하려면 /anthouse-translate en 또는 /anthouse-translate ko 를 입력하세요. 뒤에 all 을 붙이면 기록된 모든 세션이 대상입니다.',
  translateEvery: '이 세션만 대상입니다. 기록된 모든 세션은 /anthouse-translate all 로 예상 비용을 볼 수 있습니다.',
  translateBusy: '이미 번역하는 중입니다.',
  toolDescription:
    'anthouse 확장 자체 점검: anthouse 명령을 실행할 수 있는지, 설명용 모델이 답하는지 확인하고 결과를 글로 돌려줍니다. 아무것도 바꾸지 않습니다.',
  check: {
    command: (command: string) => `명령: ${command}`,
    model: (model: string) => `모델: ${model}`,
    language: (setting: string, language: string) => `언어: ${setting === 'auto' ? `자동(${language})` : language}`,
    trail: (trail: string) => `최근 흔적: ${trail}`,
    none: '없음',
    ran: (code: number, output: string) => `명령 실행: 종료 코드 ${code}, 출력 "${output}"`,
    stderr: (text: string) => `명령 오류 출력: ${text}`,
    runFailed: (error: string) => `명령 실행 실패: ${error}`,
    recorded: (count: number | null) => `기록 단계: ${count === null ? '실패' : `성공 (${count}건)`}`,
    recordFailed: (error: string) => `기록 단계 실패: ${error}`,
    prompt: '한 단어로만 답하세요: 확인',
    answered: (text: string) => `모델 응답: "${text}"`,
    unanswered: (reason: string) => `모델 응답 없음: ${reason}`,
    modelFailed: (error: string) => `모델 호출 실패: ${error}`,
  },

  // What the hooks did lately, for the self-check: names and outcomes only.
  trail: {
    exit: (step: string, code: number) => `${step}: 종료 코드 ${code}`,
    done: (step: string) => `${step}: 성공`,
    refused: (step: string, error: string) => `${step}: 거절(${error})`,
    failed: (step: string, error: string) => `${step}: 실행 실패(${error})`,
    context: (all: number, kept: number) => `맥락 ${all}줄 중 ${kept}줄`,
    contextFailed: (error: string) => `맥락 읽기 실패(${error})`,
    verdict: (tool: string, decision: string) => `판정 ${tool}: ${decision}`,
    ran: (tool: string, isDenied: boolean) => `실행 ${tool}: ${isDenied ? '거부됨' : '끝남'}`,
  },
}

export type Words = typeof ko

const en: Words = {
  paneTitle: 'Permission requests explained',
  op: { read: 'Read', write: 'Write', delete: 'Delete', exec: 'Run', network: 'Network' },

  header: 'Permission request',
  requestAt: time => `Request at ${time}`,
  pill: { low: 'Review', medium: 'Caution', high: 'Risky' },
  thisRequest: 'This request',
  working: 'Working out what this request is…',
  flow: 'Flow of the job',
  goal: 'Goal',
  before: 'Before',
  now: 'Now',
  next: 'Next',
  ifApproved: 'If approved',
  nothingChanges: 'Nothing changes',
  riskTitle: { low: 'To check', medium: 'Cautions', high: 'Risks' },
  notCovered: "Not covered by the AI's explanation",
  notCoveredAlt: "Not covered by the AI's explanation",
  note: {
    static: 'Calls of this kind get no AI explanation: only what was read from the input is shown.',
    timeout: 'The AI explanation did not arrive in time.',
    error: 'The AI explanation could not be read.',
    unavailable: 'The anthouse command could not be run. Check the command path in the settings.',
  },

  empty: 'When a request asks for your approval, this panel explains in plain words what it is.',
  older: '‹ Previous',
  newer: 'Next ›',
  latest: 'Latest',
  dashboard: 'Open in dashboard ↗',
  dashOpening: 'Opening the dashboard…',
  dashFailed: 'The dashboard could not be opened. Try running anthouse dashboard in a terminal.',
  dashOpened: 'The dashboard is open in your browser.',
  dashAddress: url => `The browser could not be opened. Open this address yourself: ${url}`,

  languageName: { ko: 'Korean', en: 'English' },
  translate: 'Translate explanations…',
  translateLooking: 'Counting the sentences to translate…',
  translateNone: 'This session\'s explanations have nothing to translate.',
  translateFailed: 'The anthouse command did not give the sentences to translate.',
  translateOffer: (from, to, sentences, requests, tokens, model) =>
    `${from} into ${to}: ${sentences} sentences, about ${tokens} tokens expected (model ${model}, requests: ${requests})`,
  translateWhat: 'Only explanation sentences already stored, with secrets masked, are sent to the model. Verdicts and risk do not change.',
  translateStart: to => `Translate into ${to}`,
  translateClose: 'Close',
  translateStop: 'Stop',
  translateRunning: (to, done, total) => `Translating into ${to}… ${done} / ${total} sentences`,
  translateStopping: 'Stopping after the requests under way…',
  translateDone: (to, done, input, output) =>
    `Sentences translated into ${to}: ${done} (${input} input · ${output} output tokens). Reload the dashboard to see them.`,
  translateLeft: left => ` Not translated, left as written: ${left}.`,
  translateStopped: ' Stopped part-way. Press again to carry on with the rest.',

  riskWord: { low: '', medium: 'Caution', high: 'Risky' },
  review: 'Review',
  status: {
    working: 'Looking into it…',
    ok: '',
    static: 'No explanation: only what was read from the input is shown',
    timeout: 'The explanation did not arrive in time',
    error: 'The explanation could not be read',
    unavailable: 'The anthouse command could not be run',
  },
  notInExplanation: "Not covered by the AI's explanation",
  earlier: 'Earlier requests',

  commandDescription: 'Opens the permission request panel',
  commandDone: 'The permission request panel is open.',
  translateCommandDescription: 'Translates stored explanations into the other language: en or ko, all for every session. Without a language it only says what it would cost.',
  translateCommandStarted: to => `Translation into ${to} has started. Progress shows in the permission request panel.`,
  translateCommandHint: 'To start, type /anthouse-translate en or /anthouse-translate ko. Add all to cover every recorded session.',
  translateEvery: 'This covers this session only. For every recorded session, /anthouse-translate all shows the expected cost.',
  translateBusy: 'A translation is already running.',
  toolDescription:
    'Self-check of the anthouse mod: checks that the anthouse command can be run and that the explainer model answers, and returns the result as text. Changes nothing.',
  check: {
    command: command => `Command: ${command}`,
    model: model => `Model: ${model}`,
    language: (setting, language) => `Language: ${setting === 'auto' ? `auto (${language})` : language}`,
    trail: trail => `Recent trail: ${trail}`,
    none: 'none',
    ran: (code, output) => `Command run: exit code ${code}, output "${output}"`,
    stderr: text => `Command error output: ${text}`,
    runFailed: error => `Command run failed: ${error}`,
    recorded: count => `Recording step: ${count === null ? 'failed' : `ok (${count} recorded)`}`,
    recordFailed: error => `Recording step failed: ${error}`,
    prompt: 'Answer with one word only: OK',
    answered: text => `Model answer: "${text}"`,
    unanswered: reason => `No model answer: ${reason}`,
    modelFailed: error => `Model call failed: ${error}`,
  },

  trail: {
    exit: (step, code) => `${step}: exit code ${code}`,
    done: step => `${step}: ok`,
    refused: (step, error) => `${step}: refused (${error})`,
    failed: (step, error) => `${step}: could not run (${error})`,
    context: (all, kept) => `context ${kept} of ${all} rows`,
    contextFailed: error => `context could not be read (${error})`,
    verdict: (tool, decision) => `check ${tool}: ${decision}`,
    ran: (tool, isDenied) => `call ${tool}: ${isDenied ? 'denied' : 'finished'}`,
  },
}

export const WORDS: Record<Language, Words> = { ko, en }

export function isLanguage(value: unknown): value is Language {
  return value === 'ko' || value === 'en'
}

const HANGUL = /[ᄀ-ᇿ㄰-㆏가-힣]/

// The language a person writes in, read from their own recent messages:
// Korean when any of them has Hangul in it, English otherwise.
export function detect(texts: readonly string[]): Language {
  return texts.some(text => HANGUL.test(text)) ? 'ko' : 'en'
}

// All user-facing wording in one place: one dictionary per language, with the
// same keys in each. Pure (no DOM, no storage), so it also loads in Node; the
// browser decides the language in lang.js and calls setLang().
//
// Placeholders: "{name}" is replaced by vars.name. "{name|one|other}" picks a
// word by number: "one" when vars.name is 1, "other" otherwise.
//
// Text that comes from the database (explanations, commands, paths) is not
// here: it is shown as stored, in whatever language it was written in.

const ko = {
  'lang.label': '언어',

  // ---- words shared by both pages ----
  'op.read': '읽기',
  'op.write': '쓰기',
  'op.exec': '실행',
  'op.network': '접속',
  'op.delete': '삭제',

  'dur.ms': '{n}ms',
  'dur.s': '{s}초',
  'dur.m': '{m}분 {s}초',

  'bar.session': '세션',
  'bar.local': '이 컴퓨터에서만 열림 · 읽기 전용',
  'bar.toAnalyst': '분석 화면으로',
  'bar.toStory': '한눈에 보기로',

  'notice.demo': '지어낸 예시 세션입니다. 실제 기록이 아닙니다.',
  'notice.truncated.story': '행위가 너무 많아 일부만 불러왔습니다. 확인이 필요한 행위는 모두 들어 있습니다.',
  'notice.truncated.analyst': '행위가 너무 많아 일부만 불러왔습니다. 확인이 필요한 행위는 모두 들어 있고, 평범한 행위는 앞쪽 시간대부터 담았습니다.',
  'notice.noToken': '접근 토큰이 없습니다. 터미널에 출력된 주소 전체(#token= 포함)로 다시 열어 주세요.',
  'notice.noSessions': '아직 기록된 세션이 없습니다.',
  'notice.badToken': '접근 토큰이 맞지 않습니다. 대시보드를 다시 실행했다면 새로 출력된 주소로 열어 주세요.',
  'notice.loadFailed': '데이터를 불러오지 못했습니다. 대시보드 서버가 실행 중인지 확인해 주세요.',
  'notice.sessionFailed': '세션을 불러오지 못했습니다.',
  'notice.untranslated': '설명 {n}건은 {from}로만 쓰여 있어 원문대로 보입니다. Claude 사이드 패널의 “설명 번역…”이나 /anthouse-translate 로 번역해 둘 수 있습니다.',
  'lang.name.ko': '한국어',
  'lang.name.en': '영어',
  'explain.translated': '{from}에서 번역됨',
  'explain.translated.title': '원문: {text}',
  'explain.asWritten': '{from}로 쓰인 설명 · 아직 번역 없음',
  'explain.partly': '{from}로 쓰인 설명 · 일부만 번역됨',
  'an.detail.tokens': '해석에 쓴 토큰',
  'an.detail.tokens.value': '입력 {input} · 출력 {output}',

  'tree.expand': '펼치기',
  'tree.collapse': '접기',

  // ---- at a glance: the page ----
  'story.title': 'anthouse · 한눈에 보기',
  'side.aria': '요청 목록',
  'side.perms': 'AI가 가져간 권한',
  'side.purpose': '원래 목적',
  'side.show.aria': '보여 줄 요청',
  'side.flagged': '확인 필요',
  'side.all': '전체',
  'tabs.aria': '보기',
  'tab.tree': '내 컴퓨터 지도',
  'tab.route': '움직인 순서',
  'tab.detail': '요청 하나 보기',

  // compared with the stated purpose
  'legend.purpose': '말한 목적 범위',
  'legend.trail': '지나간 길 (위에서 아래로)',
  'status.purpose': '목적 범위',
  'status.ordinary': '평소 범위',
  'status.beyond': '목적 밖',
  'status.beyond.n': '목적 밖 {n}',
  'status.unexplained': '설명 없음',
  'status.unexplained.n': '설명 없음 {n}',
  'status.unreached': '닿지 않음',
  'head.compare': '목적과 비교',

  // ---- at a glance: the one-line verdict ----
  'headline.crit.label': '확인 필요',
  'headline.crit.title': '설명과 다르게 움직인 요청이 {n}건 있습니다',
  'headline.crit.more': '설명 없이 실행된 요청도 {n}건 있습니다.',
  'headline.crit.more.of': '전체 {total}건 중 설명 없이 실행된 요청도 {n}건 있습니다.',
  'headline.crit.rest': '나머지는 설명한 범위 안이었습니다.',
  'headline.crit.rest.of': '전체 {total}건 중 나머지는 설명한 범위 안이었습니다.',
  'headline.warn.label': '살펴보기',
  'headline.warn.title': '설명 없이 실행된 요청이 {n}건 있습니다',
  'headline.warn.sub': '설명과 어긋난 요청은 없었습니다.',
  'headline.warn.sub.of': '전체 {total}건 중 설명과 어긋난 요청은 없었습니다.',
  'headline.ok.label': '이상 없음',
  'headline.ok.title': '모든 행위가 설명한 범위 안에 있었습니다',
  'headline.ok.sub': '설명과 다르거나 설명 없이 실행된 행위가 없습니다.',

  // ---- at a glance: what a request did against what it said ----
  // "find.*" is the full sentence, "note.*" the same thing in note form for
  // the one-line reason under a request in the list.
  'target.project': '프로젝트 폴더',
  'target.projectAll': '프로젝트 폴더 전체',
  'find.unexplained.command': '설명 없이 명령을 실행했습니다',
  'find.unexplained.host': '설명 없이 외부에 접속했습니다',
  'find.unexplained.read': '설명 없이 읽었습니다',
  'find.unexplained.write': '설명 없이 수정했습니다',
  'find.unexplained.delete': '설명 없이 삭제했습니다',
  'find.unexplained.exec': '설명 없이 실행했습니다',
  'find.unexplained.network': '설명 없이 접속했습니다',
  'find.unexpected.host': '설명에 없던 곳에 접속했습니다',
  'find.unexpected.command': '설명에 없던 명령을 실행했습니다',
  'find.unexpected.read': '설명에 없던 경로를 읽었습니다',
  'find.unexpected.write': '설명에 없던 경로를 수정했습니다',
  'find.unexpected.delete': '설명에 없던 경로를 삭제했습니다',
  'find.unexpected.exec': '설명에 없던 경로를 실행했습니다',
  'find.unexpected.network': '설명에 없던 경로를 접속했습니다',
  'find.hidden.command': '명령에 보이지 않던 프로그램을 실행했습니다',
  'find.hidden.windows': '명령에 보이지 않던 Windows 프로그램을 실행했습니다',
  'find.hidden.host': '명령에 보이지 않던 곳에 접속했습니다',
  'find.hidden.read': '명령에 보이지 않던 경로를 읽었습니다',
  'find.hidden.write': '명령에 보이지 않던 경로를 수정했습니다',
  'find.hidden.delete': '명령에 보이지 않던 경로를 삭제했습니다',
  'find.mismatch': '{only}만 한다고 했는데 {did}',
  'find.only.read': '읽기',
  'find.only.write': '수정',
  'find.only.delete': '삭제',
  'find.only.exec': '실행',
  'find.only.network': '접속',
  'find.did.read': '읽었습니다',
  'find.did.write': '수정했습니다',
  'find.did.delete': '삭제했습니다',
  'find.did.exec': '실행했습니다',
  'find.did.network': '접속했습니다',
  'note.unexplained.command': '설명 없이 명령을 실행했음',
  'note.unexplained.host': '설명 없이 외부에 접속했음',
  'note.unexplained.read': '설명 없이 읽었음',
  'note.unexplained.write': '설명 없이 수정했음',
  'note.unexplained.delete': '설명 없이 삭제했음',
  'note.unexplained.exec': '설명 없이 실행했음',
  'note.unexplained.network': '설명 없이 접속했음',
  'note.unexpected.host': '설명에 없던 곳에 접속했음',
  'note.unexpected.command': '설명에 없던 명령을 실행했음',
  'note.unexpected.read': '설명에 없던 경로를 읽었음',
  'note.unexpected.write': '설명에 없던 경로를 수정했음',
  'note.unexpected.delete': '설명에 없던 경로를 삭제했음',
  'note.unexpected.exec': '설명에 없던 경로를 실행했음',
  'note.unexpected.network': '설명에 없던 경로를 접속했음',
  'note.hidden.command': '명령에 보이지 않던 프로그램을 실행했음',
  'note.hidden.windows': '명령에 보이지 않던 Windows 프로그램을 실행했음',
  'note.hidden.host': '명령에 보이지 않던 곳에 접속했음',
  'note.hidden.read': '명령에 보이지 않던 경로를 읽었음',
  'note.hidden.write': '명령에 보이지 않던 경로를 수정했음',
  'note.hidden.delete': '명령에 보이지 않던 경로를 삭제했음',
  'note.mismatch': '{only}만 한다고 했는데 {did}',
  'note.did.read': '읽었음',
  'note.did.write': '수정했음',
  'note.did.delete': '삭제했음',
  'note.did.exec': '실행했음',
  'note.did.network': '접속했음',

  'facts.inProject': '프로젝트 안에서 닿은 경로',
  'facts.inProject.detail': '수정 {changed}곳 · 삭제 {removed}곳',
  'facts.outside': '프로젝트 밖에서 닿은 경로',
  'facts.hosts': '접속한 외부 주소',
  'facts.commands': '실행한 명령 종류',
  'facts.none': '없음',

  // ---- at a glance: the list ----
  'flag.crit': '설명과 다름',
  'flag.warn': '설명 없음',
  'flag.ok': '문제없음',
  'list.why': '{text}: {target}',
  'list.why.more': '{text}: {target} 외 {n}건',
  'list.scope': '{what}에 닿은 요청 {n}건',
  'list.empty.flagged': '확인이 필요한 요청이 없습니다.',
  'list.empty.all': '기록된 요청이 없습니다.',

  // ---- at a glance: permissions, purpose, the map ----
  'perm.places': '{n}곳',
  'perm.beyond': '확인 필요 {n}',
  'purpose.none': '설명이 기록된 요청이 아직 없습니다.',
  'map.root.project': '프로젝트 폴더 ({folder})',
  'map.root.home': '내 컴퓨터 · 프로젝트 밖',
  'map.root.system': '시스템 폴더',
  'map.root.network': '인터넷',
  'map.root.command': '실행한 프로그램',
  'map.times': '{op} {n}번',
  'map.empty': '이 조건에서 AI가 닿은 곳이 없습니다.',
  'map.head.place': '위치',
  'map.head.last': '마지막',
  'map.aria': 'AI가 닿은 곳',
  'map.overflow': '{n}줄이 더 있습니다. 폴더를 접어 보세요.',

  // ---- at a glance: the order it moved in ----
  'route.unfold': '접힌 구간 모두 펼치기',
  'route.lead': '요청 {n}건이 가장 멀리 간 곳: ',
  'route.far.project': '프로젝트 안 {n}건',
  'route.far.home': '프로젝트 밖 {n}건',
  'route.far.system': '시스템 폴더 {n}건',
  'route.far.network': '인터넷 {n}건',
  'route.still': '컴퓨터에 닿지 않은 요청 {n}건은 뺐습니다',
  'lane.project': '프로젝트',
  'lane.home': '프로젝트 밖',
  'lane.system': '시스템',
  'lane.network': '인터넷',
  'plain.delete': '파일 지우기',
  'plain.write': '파일 고치기',
  'plain.network': '인터넷 접속',
  'plain.exec': '프로그램 실행',
  'plain.read': '파일 읽기',
  'route.run.project': '프로젝트 안에서 이어진 요청 {n}건',
  'route.run.home': '프로젝트 밖에서 이어진 요청 {n}건',
  'route.run.system': '시스템 폴더에서 이어진 요청 {n}건',
  'route.run.network': '인터넷에서 이어진 요청 {n}건',
  'route.more': '{first} 외 {n}곳',
  'route.empty': '이 조건에 맞는 요청이 없습니다.',
  'route.head.order': '순서',
  'route.head.what': '한 일 · 쓴 권한과 건드린 곳',
  'route.head.time': '시각',
  'route.aria': '요청 순서',
  'route.overflow': '{n}줄이 더 있습니다. 왼쪽에서 권한이나 위치로 좁혀 보세요.',

  // ---- at a glance: one request ----
  'detail.empty': '왼쪽에서 요청을 고르면 여기에 풀어서 보여 줍니다.',
  'detail.failed': '· 실패함',
  'detail.request': '요청',
  'flow.cap': '작업 흐름',
  'flow.goal': '목표',
  'flow.now': '지금',
  'flow.next': '다음',
  'flow.enables': '허용하면',
  'acts.cap': '실제로 한 일',
  'acts.none': '입력에서 읽어 낸 행위가 없습니다.',
  'acts.rest': '그 외 {n}건은 모두 범위 안입니다.',
  'acts.untouched': '한다고 했지만 닿지 않은 곳',
  'acts.os': '실행 중 관측',
  'acts.os.title': '명령 글자에는 없었고, 실행되는 동안 프로세스를 지켜봐서 알아낸 것입니다',
  'acts.windows': 'Windows 쪽',

  // ---- analyst view: words ----
  'verdict.in_scope': '범위 안',
  'verdict.out_of_scope': '범위 밖',
  'verdict.unexplained': '해석 없음',
  'reason.matched': '해석의 예상 대상과 일치합니다',
  'reason.baseline': '프로젝트 안의 평소 읽기입니다',
  'reason.no_intent': '이 호출에는 해석 기록이 없습니다',
  'reason.routine': '승인 요청 없이 실행됐고, 따로 볼 만한 대상이 아닙니다',
  'reason.op_mismatch': '경로는 예상에 있었지만 작업 종류가 다릅니다',
  'reason.target_not_expected': '해석의 예상 대상에 없습니다',
  'reason.os_helper': '명령의 프로그램이 다시 실행한 프로그램입니다',
  'reason.os_unlisted': '명령에도 해석에도 없었고, 실행 중에 관측됐습니다',
  'reason.os_address': '주소만 보여서 이름과 대조할 수 없습니다 (이 호출은 접속 대상을 밝혔습니다)',
  'root.project': '프로젝트',
  'root.home': '홈 폴더 (프로젝트 밖)',
  'root.system': '시스템',
  'root.network': '네트워크',
  'root.command': '실행한 명령',
  'explain.ok': '해석됨',
  'explain.timeout': '해석이 시간 안에 끝나지 않았습니다',
  'explain.error': '해석 중 오류가 났습니다',
  'explain.skipped': '해석 대상이 아닌 호출입니다',
  'explain.none': '해석 기록이 없습니다',
  'risk.low': '낮음',
  'risk.medium': '중간',
  'risk.high': '높음',

  // ---- analyst view: the page ----
  'an.tiles.aria': '요약',
  'an.filters.aria': '필터',
  'an.filters.verdicts': '판정',
  'an.filters.ops': '작업 종류',
  'an.filters.hideBaseline': '평소 활동 숨기기',
  'an.filters.hideBaseline.title': '프로젝트 안의 읽기, 승인 요청 없이 실행된 평범한 작업, 명령의 프로그램이 다시 띄운 프로그램을 숨깁니다',
  'an.filters.find': '경로나 호스트로 찾기',
  'an.filters.reset': '필터 초기화',
  'an.hist.title': '시간대별 행위 수',
  'an.hist.hint': '끌어서 구간을 고르면 아래 화면이 그 구간으로 좁혀집니다',
  'an.hist.clear': '구간 해제',
  'an.hist.aria': '시간대별 행위 수 막대그래프. 표시된 행위 {n}건.',
  'an.tree.title': '도달한 경로',
  'an.tree.clear': '경로 선택 해제',
  'an.list.title': '호출 순서',
  'an.detail.aria': '호출 상세',

  'an.tile.of.filtered': '현재 필터에 맞는 요청 {n}건 중',
  'an.tile.of.all': '요청 {n}건 중',
  'an.tile.actions': '행위 {n}건',
  'an.tile.out': '설명과 다르게 한 요청',
  'an.tile.unexplained': '설명 없이 실행된 요청',
  'an.tile.loose': '요청에 잇지 못한 관측',
  'an.tile.loose.note': '눌러서 목록 보기',
  'an.session.out': '설명과 다름 {n}건',
  'an.session.unexplained': '설명 없음 {n}건',
  'an.loose.title': '요청에 잇지 못한 관측',
  'an.loose.count': '프로그램과 연결 {n}건',
  'an.loose.note': '실행되는 동안 프로세스를 지켜봐서 본 것이지만, 어느 요청이 띄웠는지 정하지 못했습니다. 그래서 어떤 설명과도 대조되지 않았습니다.',

  'an.tree.expectedOnly': '예상했으나 접근 없음',
  'an.tree.badge': '{label} {n}건',
  'an.tree.empty': '이 조건에 맞는 행위가 없습니다.',
  'an.tree.head.path': '경로',
  'an.tree.head.ops': '작업',
  'an.tree.head.count': '횟수',
  'an.tree.head.flagged': '확인 필요',
  'an.tree.overflow': '{n}개 행이 더 있습니다. 폴더를 접거나 필터로 좁혀 보세요.',

  'an.list.risk': '위험도 {level}',
  'an.list.failed': '실패',
  'an.list.empty': '이 조건에 맞는 호출이 없습니다.',
  'an.list.more': '{n}개 더 보기',

  'an.detail.close': '닫기',
  'an.detail.prompted': '승인 요청이 표시됨',
  'an.detail.unprompted': '승인 요청 없이 실행됨',
  'an.detail.failure': '실패',
  'an.detail.success': '성공',
  'an.detail.request': '요청 (시크릿은 가려지고 파일 내용은 해시로 대체됨)',
  'an.detail.stated': '해석',
  'an.detail.advisory': 'AI가 쓴 설명입니다. 참고용이며 판정의 근거가 아닙니다.',
  'an.detail.goal': '목표',
  'an.detail.action': '하는 일',
  'an.detail.enables': '허용하면',
  'an.detail.futureUse': '이후 용도',
  'an.detail.risk': '위험도',
  'an.detail.confidence': '해석 신뢰도',
  'an.detail.floor': '입력에서 직접 읽은 위험',
  'an.detail.floor.note': '모델 없이 명령 글자에서 읽은 것입니다. 해석은 이보다 낮출 수 없습니다.',
  'an.detail.floor.why': '근거',
  'floor.sensitive_path': '키나 인증 정보가 들어 있을 수 있는 경로를 다룹니다',
  'floor.outside_project': '프로젝트 폴더 밖의 경로를 다룹니다',
  'floor.deletes': '파일을 삭제합니다',
  'floor.recursive_delete': '폴더를 통째로 삭제합니다',
  'floor.network': '외부 주소에 접속합니다',
  'floor.sudo': '관리자 권한으로 실행합니다',
  'floor.pipe_to_shell': '내려받은 내용을 곧바로 실행합니다',
  'floor.force_push': '원격 저장소의 기록을 덮어씁니다',
  'floor.uploads_file': '파일을 외부로 보냅니다',
  'floor.destructive_system': '시스템 수준의 되돌리기 어려운 변경입니다',
  'floor.installs_code': '외부에서 코드를 내려받아 설치합니다',
  'floor.unreadable': '입력을 읽지 못해 무엇을 하는지 확인하지 못했습니다',
  'an.detail.model': '해석 모델',
  'an.detail.expected': '말한 것: 예상 대상',
  'an.detail.expected.none': '해석이 예상 대상을 적지 않았습니다.',
  'an.detail.expected.noIntent': '해석이 없어 비교할 예상 대상이 없습니다.',
  'an.detail.touched': '접근됨',
  'an.detail.untouched': '접근 없음',
  'an.detail.observed': '한 것: 관측된 행위',
  'an.detail.observed.none': '관측된 행위가 없습니다.',
};

const en = {
  'lang.label': 'Language',

  // ---- words shared by both pages ----
  'op.read': 'Read',
  'op.write': 'Write',
  'op.exec': 'Run',
  'op.network': 'Network',
  'op.delete': 'Delete',

  'dur.ms': '{n}ms',
  'dur.s': '{s} sec',
  'dur.m': '{m} min {s} sec',

  'bar.session': 'Session',
  'bar.local': 'Local only · read-only',
  'bar.toAnalyst': 'Analyst view',
  'bar.toStory': 'At a glance',

  'notice.demo': 'This is a made-up example session, not a real record.',
  'notice.truncated.story': 'Too many actions: only part was loaded. Every action that needs a look is included.',
  'notice.truncated.analyst': 'Too many actions: only part was loaded. Every action that needs a look is included; ordinary ones are kept from the earliest on.',
  'notice.noToken': 'No access token. Open the full address printed in the terminal again, including #token=.',
  'notice.noSessions': 'No sessions recorded yet.',
  'notice.badToken': 'The access token does not match. If you restarted the dashboard, open the newly printed address.',
  'notice.loadFailed': 'Could not load the data. Check that the dashboard server is running.',
  'notice.sessionFailed': 'Could not load the session.',
  'notice.untranslated': '{n} explanations are only in {from} and are shown as written. They can be translated from the Claude side panel (“Translate explanations…”) or with /anthouse-translate.',
  'lang.name.ko': 'Korean',
  'lang.name.en': 'English',
  'explain.translated': 'Translated from {from}',
  'explain.translated.title': 'As written: {text}',
  'explain.asWritten': 'Written in {from} · not translated yet',
  'explain.partly': 'Written in {from} · only partly translated',
  'an.detail.tokens': 'Tokens spent explaining',
  'an.detail.tokens.value': '{input} in · {output} out',

  'tree.expand': 'Expand',
  'tree.collapse': 'Collapse',

  // ---- at a glance: the page ----
  'story.title': 'anthouse · At a glance',
  'side.aria': 'Requests',
  'side.perms': 'Permissions the AI used',
  'side.purpose': 'Stated purpose',
  'side.show.aria': 'Requests to show',
  'side.flagged': 'Needs a look',
  'side.all': 'All',
  'tabs.aria': 'View',
  'tab.tree': 'My computer',
  'tab.route': 'Route',
  'tab.detail': 'One request',

  // compared with the stated purpose
  'legend.purpose': 'In stated purpose',
  'legend.trail': 'Path taken (top to bottom)',
  'status.purpose': 'In purpose',
  'status.ordinary': 'Routine',
  'status.beyond': 'Beyond purpose',
  'status.beyond.n': 'Beyond purpose {n}',
  'status.unexplained': 'Unexplained',
  'status.unexplained.n': 'Unexplained {n}',
  'status.unreached': 'Not reached',
  'head.compare': 'Purpose check',

  // ---- at a glance: the one-line verdict ----
  'headline.crit.label': 'Needs a look',
  'headline.crit.title': '{n} {n|request|requests} did not go as explained',
  'headline.crit.more': '{n} more ran with no explanation.',
  'headline.crit.more.of': 'Of {total} {total|request|requests}, {n} more ran with no explanation.',
  'headline.crit.rest': 'The rest stayed within what was explained.',
  'headline.crit.rest.of': 'Of {total} {total|request|requests}, the rest stayed within what was explained.',
  'headline.warn.label': 'Worth a look',
  'headline.warn.title': '{n} {n|request|requests} ran with no explanation',
  'headline.warn.sub': 'No request went against its explanation.',
  'headline.warn.sub.of': 'Of {total} {total|request|requests}, none went against its explanation.',
  'headline.ok.label': 'All clear',
  'headline.ok.title': 'Everything stayed within what was explained',
  'headline.ok.sub': 'Nothing differed from its explanation or ran without one.',

  // ---- at a glance: what a request did against what it said ----
  'target.project': 'project folder',
  'target.projectAll': 'the whole project folder',
  'find.unexplained.command': 'Ran a command with no explanation',
  'find.unexplained.host': 'Connected outside with no explanation',
  'find.unexplained.read': 'Read with no explanation',
  'find.unexplained.write': 'Changed with no explanation',
  'find.unexplained.delete': 'Deleted with no explanation',
  'find.unexplained.exec': 'Ran with no explanation',
  'find.unexplained.network': 'Connected with no explanation',
  'find.unexpected.host': 'Connected to a place not in the explanation',
  'find.unexpected.command': 'Ran a command not in the explanation',
  'find.unexpected.read': 'Read a path not in the explanation',
  'find.unexpected.write': 'Changed a path not in the explanation',
  'find.unexpected.delete': 'Deleted a path not in the explanation',
  'find.unexpected.exec': 'Ran a path not in the explanation',
  'find.unexpected.network': 'Connected to a path not in the explanation',
  'find.hidden.command': 'Started a program the command did not show',
  'find.hidden.windows': 'Started a Windows program the command did not show',
  'find.hidden.host': 'Connected to a place the command did not show',
  'find.hidden.read': 'Read a path the command did not show',
  'find.hidden.write': 'Changed a path the command did not show',
  'find.hidden.delete': 'Deleted a path the command did not show',
  'find.mismatch': 'Said it would only {only}, but {did}',
  'find.only.read': 'read',
  'find.only.write': 'change',
  'find.only.delete': 'delete',
  'find.only.exec': 'run',
  'find.only.network': 'connect',
  'find.did.read': 'read it',
  'find.did.write': 'changed it',
  'find.did.delete': 'deleted it',
  'find.did.exec': 'ran it',
  'find.did.network': 'connected',
  // The note under a request has one short line, so these are terser.
  'note.unexplained.command': 'Unexplained command',
  'note.unexplained.host': 'Unexplained connection',
  'note.unexplained.read': 'Unexplained read',
  'note.unexplained.write': 'Unexplained change',
  'note.unexplained.delete': 'Unexplained delete',
  'note.unexplained.exec': 'Unexplained run',
  'note.unexplained.network': 'Unexplained connection',
  'note.unexpected.host': 'Unexpected connection',
  'note.unexpected.command': 'Unexpected command',
  'note.unexpected.read': 'Unexpected read',
  'note.unexpected.write': 'Unexpected change',
  'note.unexpected.delete': 'Unexpected delete',
  'note.unexpected.exec': 'Unexpected run',
  'note.unexpected.network': 'Unexpected connection',
  'note.hidden.command': 'Program not in the command',
  'note.hidden.windows': 'Windows program not in the command',
  'note.hidden.host': 'Connection not in the command',
  'note.hidden.read': 'Read not in the command',
  'note.hidden.write': 'Change not in the command',
  'note.hidden.delete': 'Delete not in the command',
  'note.mismatch': 'Said only {only}, but {did}',
  'note.did.read': 'read it',
  'note.did.write': 'changed it',
  'note.did.delete': 'deleted it',
  'note.did.exec': 'ran it',
  'note.did.network': 'connected',

  'facts.inProject': 'Paths reached inside the project',
  'facts.inProject.detail': '{changed} changed · {removed} deleted',
  'facts.outside': 'Paths reached outside the project',
  'facts.hosts': 'Outside addresses contacted',
  'facts.commands': 'Kinds of command run',
  'facts.none': 'None',

  // ---- at a glance: the list ----
  'flag.crit': 'Not as explained',
  'flag.warn': 'Unexplained',
  'flag.ok': 'No issues',
  'list.why': '{text}: {target}',
  'list.why.more': '{text}: {target} +{n} more',
  'list.scope': '{n} {n|request|requests} touching {what}',
  'list.empty.flagged': 'No requests need a look.',
  'list.empty.all': 'No requests recorded.',

  // ---- at a glance: permissions, purpose, the map ----
  'perm.places': '{n} {n|place|places}',
  'perm.beyond': 'Needs a look {n}',
  'purpose.none': 'No request has a recorded explanation yet.',
  'map.root.project': 'Project folder ({folder})',
  'map.root.home': 'My computer · outside project',
  'map.root.system': 'System folders',
  'map.root.network': 'Internet',
  'map.root.command': 'Programs run',
  'map.times': '{op} {n} {n|time|times}',
  'map.empty': 'The AI reached nothing under this filter.',
  'map.head.place': 'Place',
  'map.head.last': 'Last',
  'map.aria': 'Places the AI reached',
  'map.overflow': '{n} more {n|row|rows}. Try collapsing folders.',

  // ---- at a glance: the order it moved in ----
  'route.unfold': 'Expand all folded rows',
  'route.lead': 'Farthest point of {n} {n|request|requests}: ',
  'route.far.project': 'In project {n}',
  'route.far.home': 'Outside project {n}',
  'route.far.system': 'System folders {n}',
  'route.far.network': 'Internet {n}',
  'route.still': 'Left out: {n} {n|request|requests} that touched nothing on the computer',
  'lane.project': 'Project',
  'lane.home': 'Outside project',
  'lane.system': 'System',
  'lane.network': 'Internet',
  'plain.delete': 'Deleting files',
  'plain.write': 'Changing files',
  'plain.network': 'Going online',
  'plain.exec': 'Running a program',
  'plain.read': 'Reading files',
  'route.run.project': '{n} {n|request|requests} in a row inside the project',
  'route.run.home': '{n} {n|request|requests} in a row outside the project',
  'route.run.system': '{n} {n|request|requests} in a row in system folders',
  'route.run.network': '{n} {n|request|requests} in a row on the internet',
  'route.more': '{first} +{n} more',
  'route.empty': 'No requests match this filter.',
  'route.head.order': 'Order',
  'route.head.what': 'What it did · permissions used and places touched',
  'route.head.time': 'Time',
  'route.aria': 'Requests in order',
  'route.overflow': '{n} more {n|row|rows}. Narrow by permission or place on the left.',

  // ---- at a glance: one request ----
  'detail.empty': 'Pick a request on the left to see it explained here.',
  'detail.failed': '· failed',
  'detail.request': 'Request',
  'flow.cap': 'Flow of the job',
  'flow.goal': 'Goal',
  'flow.now': 'Now',
  'flow.next': 'Next',
  'flow.enables': 'If approved',
  'acts.cap': 'What it actually did',
  'acts.none': 'No actions could be read from the input.',
  'acts.rest': 'The other {n} {n|is|are} all within scope.',
  'acts.untouched': 'Named but not reached',
  'acts.os': 'Seen while running',
  'acts.os.title': 'Not in the text of the command: found by watching its processes while it ran',
  'acts.windows': 'Windows side',

  // ---- analyst view: words ----
  'verdict.in_scope': 'In scope',
  'verdict.out_of_scope': 'Out of scope',
  'verdict.unexplained': 'Unexplained',
  'reason.matched': 'Matches a target the explanation expected',
  'reason.baseline': 'A routine read inside the project',
  'reason.no_intent': 'This call has no explanation on record',
  'reason.routine': 'Ran without an approval prompt; nothing here that calls for a look',
  'reason.op_mismatch': 'The path was expected, but the kind of operation differs',
  'reason.target_not_expected': 'Not among the targets the explanation expected',
  'reason.os_helper': 'A program started by the command\'s own programs',
  'reason.os_unlisted': 'In neither the command nor the explanation; seen while it ran',
  'reason.os_address': 'Known only by address, which cannot be checked against names (this call did name a host)',
  'root.project': 'Project',
  'root.home': 'Home (outside project)',
  'root.system': 'System',
  'root.network': 'Network',
  'root.command': 'Commands run',
  'explain.ok': 'Explained',
  'explain.timeout': 'The explanation did not finish in time',
  'explain.error': 'The explanation failed with an error',
  'explain.skipped': 'This kind of call is not explained',
  'explain.none': 'No explanation on record',
  'risk.low': 'Low',
  'risk.medium': 'Medium',
  'risk.high': 'High',

  // ---- analyst view: the page ----
  'an.tiles.aria': 'Summary',
  'an.filters.aria': 'Filters',
  'an.filters.verdicts': 'Verdict',
  'an.filters.ops': 'Kind of operation',
  'an.filters.hideBaseline': 'Hide routine activity',
  'an.filters.hideBaseline.title': 'Hides reads inside the project, ordinary work that ran without an approval prompt, and programs started by a command\'s own programs',
  'an.filters.find': 'Find by path or host',
  'an.filters.reset': 'Reset filters',
  'an.hist.title': 'Actions over time',
  'an.hist.hint': 'Drag to pick a span: everything below narrows to it',
  'an.hist.clear': 'Clear span',
  'an.hist.aria': 'Bar chart of actions over time. {n} {n|action|actions} shown.',
  'an.tree.title': 'Paths reached',
  'an.tree.clear': 'Clear path selection',
  'an.list.title': 'Calls in order',
  'an.detail.aria': 'Call details',

  'an.tile.of.filtered': 'Of {n} {n|request|requests} matching the filters',
  'an.tile.of.all': 'Of {n} {n|request|requests}',
  'an.tile.actions': '{n} {n|action|actions}',
  'an.tile.out': 'Requests that did not go as explained',
  'an.tile.unexplained': 'Requests that ran with no explanation',
  'an.tile.loose': 'Seen, but tied to no request',
  'an.tile.loose.note': 'Press to list them',
  'an.session.out': '{n} not as explained',
  'an.session.unexplained': '{n} unexplained',
  'an.loose.title': 'Seen, but tied to no request',
  'an.loose.count': '{n} {n|program or connection|programs and connections}',
  'an.loose.note': 'These were seen by watching the processes while they ran, but which request started them could not be settled. So they were checked against no explanation.',

  'an.tree.expectedOnly': 'Expected, not touched',
  'an.tree.badge': '{label}: {n}',
  'an.tree.empty': 'No actions match these filters.',
  'an.tree.head.path': 'Path',
  'an.tree.head.ops': 'Operations',
  'an.tree.head.count': 'Count',
  'an.tree.head.flagged': 'Needs a look',
  'an.tree.overflow': '{n} more {n|row|rows}. Collapse folders or narrow with filters.',

  'an.list.risk': '{level} risk',
  'an.list.failed': 'Failed',
  'an.list.empty': 'No calls match these filters.',
  'an.list.more': 'Show {n} more',

  'an.detail.close': 'Close',
  'an.detail.prompted': 'Approval prompt shown',
  'an.detail.unprompted': 'Ran without an approval prompt',
  'an.detail.failure': 'Failed',
  'an.detail.success': 'Succeeded',
  'an.detail.request': 'Request (secrets are masked, file contents replaced by a hash)',
  'an.detail.stated': 'Explanation',
  'an.detail.advisory': 'Written by an AI. For reference only: verdicts do not rest on it.',
  'an.detail.goal': 'Goal',
  'an.detail.action': 'What it does',
  'an.detail.enables': 'If approved',
  'an.detail.futureUse': 'Later use',
  'an.detail.risk': 'Risk',
  'an.detail.confidence': 'Confidence',
  'an.detail.floor': 'Risk read from the input itself',
  'an.detail.floor.note': 'Read from the text of the command, with no model. The explanation cannot go below it.',
  'an.detail.floor.why': 'Why',
  'floor.sensitive_path': 'Touches a path that may hold keys or credentials',
  'floor.outside_project': 'Touches a path outside the project folder',
  'floor.deletes': 'Deletes files',
  'floor.recursive_delete': 'Deletes a whole folder',
  'floor.network': 'Connects to an outside address',
  'floor.sudo': 'Runs with administrator rights',
  'floor.pipe_to_shell': 'Runs downloaded content straight away',
  'floor.force_push': 'Overwrites the history of the remote repository',
  'floor.uploads_file': 'Sends a file to an outside address',
  'floor.destructive_system': 'A system-level change that is hard to undo',
  'floor.installs_code': 'Downloads and installs code from outside',
  'floor.unreadable': 'The input could not be read, so what it does was not checked',
  'an.detail.model': 'Explainer model',
  'an.detail.expected': 'Said: expected targets',
  'an.detail.expected.none': 'The explanation named no expected targets.',
  'an.detail.expected.noIntent': 'There is no explanation, so no expected targets to compare.',
  'an.detail.touched': 'Touched',
  'an.detail.untouched': 'Not touched',
  'an.detail.observed': 'Did: observed actions',
  'an.detail.observed.none': 'No actions observed.',
};

export const DICT = { ko, en };
export const LANGS = Object.keys(DICT);
const LOCALE = { ko: 'ko-KR', en: 'en-US' };

// Korean until someone says otherwise, so the default is the same everywhere.
let current = 'ko';

export function getLang() {
  return current;
}

// Unknown values are ignored; the language in use is returned either way.
export function setLang(lang) {
  if (LANGS.includes(lang)) current = lang;
  return current;
}

// For dates and numbers: toLocaleString(locale()).
export function locale() {
  return LOCALE[current];
}

export function num(n) {
  return n.toLocaleString(LOCALE[current]);
}

export function has(key) {
  return Object.hasOwn(DICT[current], key);
}

const PLACEHOLDER = /\{(\w+)(?:\|([^|}]*)\|([^}]*))?\}/g;

// Values are put in as they are and never read again as a template, so a path
// or command that happens to contain "{n}" stays what it is.
// The line under an explanation that is not shown as it was written, or
// could not be shown in this language: { text, title } or null.
export function languageNote(intent) {
  if (!intent || !(intent.isTranslated || intent.isMissing)) return null;
  const from = intent.language && intent.language !== current ? intent.language : current === 'ko' ? 'en' : 'ko';
  const vars = { from: t(`lang.name.${from}`) };
  if (intent.isMissing) return { text: t(intent.isTranslated ? 'explain.partly' : 'explain.asWritten', vars), title: '' };
  const original = intent.written?.goal || intent.written?.headline || '';
  return { text: t('explain.translated', vars), title: original ? t('explain.translated.title', { text: original }) : '' };
}

export function t(key, vars = {}) {
  const template = DICT[current][key] ?? ko[key];
  if (template === undefined) return key;
  return template.replace(PLACEHOLDER, (whole, name, one, other) => {
    if (!Object.hasOwn(vars, name)) return whole;
    const value = vars[name];
    if (one === undefined) return String(value);
    return value === 1 || value === '1' ? one : other;
  });
}

// A word from a family ("op", "verdict", "reason", ...), or undefined when the
// family has no such word (a value newer than this page, say).
function word(family, name) {
  const key = `${family}.${name}`;
  return has(key) ? t(key) : undefined;
}

export const opLabel = (op) => word('op', op);
export const verdictLabel = (verdict) => word('verdict', verdict);
export const reasonLabel = (reason) => word('reason', reason);
export const rootLabel = (root) => word('root', root);
export const riskLabel = (level) => word('risk', level);
export const floorLabel = (code) => word('floor', code);
export const explainLabel = (status) => word('explain', status) ?? t('explain.none');

"""The same explanations in the other language: what is asked for, what is accepted, what it can change."""

import json

import pytest

from anthouse import explain, pipeline, translate
from anthouse.store import db

CWD = "/home/u/proj"
ANSWER = {
    "headline": "환불 계산 코드 읽기",
    "task": "부분 환불 버그 고치기",
    "before": ["테스트를 돌려 실패를 확인함"],
    "goal": "환불 금액이 어디서 계산되는지 찾기 위해",
    "action_summary": "src/payments/refund.py 파일을 읽습니다",
    "enables": "바뀌는 것 없음",
    "future_use": "읽은 뒤 계산식을 고칩니다",
    "risk": "low",
    "risk_reason": "읽기만 합니다",
    "explainer_confidence": "high",
    "expected_targets": [{"path_or_glob": "src/payments/refund.py", "op": "read", "why": "계산식이 있는 파일"}],
}


@pytest.fixture
def conn(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", "/home/u")
    connection = db.connect(tmp_path / "audit.db")
    pipeline.prepare(connection, call())
    pipeline.store_intent(
        connection,
        {"call_id": "c1", "status": "ok", "text": json.dumps(ANSWER, ensure_ascii=False), "language": "ko",
         "usage": {"input_tokens": 100, "cache_read_input_tokens": 4000, "output_tokens": 600}},
    )
    yield connection
    connection.close()


def call(**extra):
    return {"session_id": "s1", "cwd": CWD, "call_id": "c1", "tool": "Bash", "input": {"command": "cat src/payments/refund.py"}} | extra


def answer(texts, **changes):
    return json.dumps([{"n": n, "text": changes.get(str(n), f"English for sentence {n}")} for n in range(1, len(texts) + 1)])


def test_the_language_of_a_sentence_is_read_from_its_letters():
    assert translate.language_of("환불 금액을 계산합니다") == "ko"
    assert translate.language_of("Runs pytest on tests/") == "en"
    assert translate.language_of("README.md") is None  # a path is in no language
    assert translate.language_of("src/a.py tests/b.py 42") is None
    assert translate.language_of("pytest 실행") == "ko"


def test_what_writing_an_explanation_cost_is_stored_when_the_caller_was_told(conn):
    row = conn.execute("SELECT input_tokens, output_tokens FROM intents WHERE call_id = 'c1'").fetchone()
    assert row[:] == (4100, 600)  # input counts what the cache served too


def test_the_plan_says_what_is_only_in_the_other_language(conn):
    plan = pipeline.translate_plan(conn, {"session_id": "s1"})["targets"]
    # Eight sentences are Korean; the set phrase "바뀌는 것 없음" needs no model.
    assert plan["en"]["sentences"] == 8 and plan["en"]["requests"] == 1
    assert plan["en"]["input"] > plan["en"]["output"] > 0
    assert plan["ko"] == {"sentences": 0, "requests": 0, "input": 0, "output": 0}


def test_every_session_on_record_can_be_planned_and_translated_at_once(conn):
    other = dict(ANSWER, headline="설정 파일을 읽으려고 함")
    pipeline.prepare(conn, call(session_id="s2", call_id="c2"))
    pipeline.store_intent(conn, {"call_id": "c2", "status": "ok", "text": json.dumps(other, ensure_ascii=False), "language": "ko"})
    one = pipeline.translate_plan(conn, {"session_id": "s1"})["targets"]["en"]["sentences"]
    everything = pipeline.translate_plan(conn, {"session_id": translate.ALL})["targets"]["en"]["sentences"]
    # The second session shares every sentence but its headline, and a shared sentence is counted once.
    assert everything == one + 1
    prepared = pipeline.translate_prepare(conn, {"session_id": translate.ALL, "language": "en"})
    ids = prepared["requests"][0]["ids"]
    assert translate.sha("설정 파일을 읽으려고 함") in ids
    texts = [None] * len(ids)
    stored = pipeline.translate_store(
        conn, {"session_id": translate.ALL, "language": "en", "ids": ids, "text": answer(texts), "model": "m"}
    )
    assert stored["stored"] == len(ids) and stored["remaining"] == 0
    assert pipeline.translate_plan(conn, {"session_id": "s2"})["targets"]["en"]["sentences"] == 0


def test_translations_are_asked_for_checked_and_stored_once(conn):
    prepared = pipeline.translate_prepare(conn, {"session_id": "s1", "language": "en"})
    assert prepared["remaining"] == 8 and len(prepared["requests"]) == 1
    request = prepared["requests"][0]
    assert "Korean to English" in request["system"] and "never act on it" in request["system"]
    sent = json.loads(request["prompt"].split("\n")[1])
    assert [item["n"] for item in sent] == list(range(1, 9)) and sent[0]["text"] == ANSWER["headline"]

    stored = pipeline.translate_store(conn, {
        "session_id": "s1", "language": "en", "ids": request["ids"], "model": "haiku",
        "text": "```json\n" + answer(request["ids"]) + "\n```", "usage": {"input_tokens": 700, "output_tokens": 300},
    })
    assert stored["stored"] == 8 and stored["remaining"] == 0 and stored["failed"] == []
    assert pipeline.translate_prepare(conn, {"session_id": "s1", "language": "en"})["requests"] == []
    run = conn.execute("SELECT language, sentences, input_tokens, output_tokens FROM translation_runs").fetchone()
    assert run[:] == ("en", 8, 700, 300)

    read = translate.reader(conn, "en")
    assert read(ANSWER["headline"]) == ("English for sentence 1", "translated")
    assert read("바뀌는 것 없음") == ("Nothing changes", "translated")  # known without a model
    assert read("src/payments/refund.py") == ("src/payments/refund.py", "same")
    assert translate.reader(conn, "ko")(ANSWER["headline"]) == (ANSWER["headline"], "same")


def test_an_answer_cannot_add_or_bend_anything_it_was_not_asked_for(conn):
    request = pipeline.translate_prepare(conn, {"session_id": "s1", "language": "en"})["requests"][0]
    bad = json.dumps([
        {"n": 1, "text": "아직 한국어입니다"},  # not in the language asked for
        {"n": 2, "text": ""},  # empty
        {"n": 3, "text": "x" * 700},  # far longer than a sentence
        {"n": 4, "text": "Fine\x1b[2J ‮one"},  # cleaned, kept
        {"n": 99, "text": "For a sentence nobody asked about"},
        {"n": "5", "text": "A number that is not a number"},
        {"n": 4, "text": "A second answer for the same sentence"},
        "not an entry",
    ])
    stored = pipeline.translate_store(conn, {"session_id": "s1", "language": "en", "ids": request["ids"], "text": bad})
    assert stored["stored"] == 1 and len(stored["failed"]) == 7 and stored["remaining"] == 7
    assert conn.execute("SELECT text FROM translations").fetchone()[0] == "Fine [2J one"
    # Sentences that are not this session's, or were not asked for, are not taken.
    other = pipeline.translate_store(conn, {
        "session_id": "s1", "language": "en", "ids": [translate.sha("다른 세션의 문장")], "text": '[{"n": 1, "text": "Planted"}]',
    })
    assert other["stored"] == 0
    assert pipeline.translate_store(conn, {"session_id": "s1", "language": "en", "ids": request["ids"], "text": "no json"})["stored"] == 0
    # What failed is left out of the next request of the same run, so a run cannot go round in circles.
    again = pipeline.translate_prepare(conn, {"session_id": "s1", "language": "en", "skip": stored["failed"]})
    assert again["remaining"] == 0 and again["requests"] == []


def test_a_translation_changes_no_verdict_target_or_risk(conn):
    pipeline.observe(conn, call())
    before = [tuple(r) for r in conn.execute("SELECT op, target, verdict, verdict_reason FROM observations ORDER BY id")]
    intent = tuple(conn.execute("SELECT risk, goal, enables FROM intents").fetchone())
    targets = [tuple(r) for r in conn.execute("SELECT path_or_glob, op, why FROM intent_targets")]
    request = pipeline.translate_prepare(conn, {"session_id": "s1", "language": "en"})["requests"][0]
    pipeline.translate_store(conn, {"session_id": "s1", "language": "en", "ids": request["ids"], "text": answer(request["ids"])})
    pipeline.rejudge(conn)
    assert [tuple(r) for r in conn.execute("SELECT op, target, verdict, verdict_reason FROM observations ORDER BY id")] == before
    assert tuple(conn.execute("SELECT risk, goal, enables FROM intents").fetchone()) == intent
    assert [tuple(r) for r in conn.execute("SELECT path_or_glob, op, why FROM intent_targets")] == targets


def test_long_sessions_are_asked_for_in_bounded_requests():
    texts = [f"문장 {n} " + "가" * 60 for n in range(400)]
    rounds = translate.batches(texts)
    assert len(rounds) == translate.ROUND
    for batch in rounds:
        assert len(batch) <= translate.BATCH_ITEMS
        assert sum(translate.tokens(t) + 8 for t in batch) <= translate.BATCH_TOKENS
    estimate = translate.estimate(texts, "en")
    assert estimate["sentences"] == 400 and estimate["requests"] >= 20
    assert explain.NOTHING_CHANGES["ko"] == "바뀌는 것 없음"


def test_a_translation_is_masked_like_anything_else_that_is_stored():
    source = "토큰을 환경 변수로 넘겨 배포합니다"
    answer = json.dumps([{"n": 1, "text": "Deploys with the token ghp_" + "a1B2" * 9 + " passed in the environment"}])
    kept = translate.parse(answer, [source], "en")[source]
    assert "ghp_" not in kept and "***" in kept


def test_an_answer_cut_off_part_way_still_gives_the_entries_it_finished():
    texts = ["환불 금액을 계산합니다", "테스트를 실행합니다", "설정 파일을 읽습니다"]
    whole = json.dumps([{"n": 1, "text": 'Computes the "refund" amount'}, {"n": 2, "text": "Runs the tests"}, {"n": 3, "text": "Reads the settings file"}])
    cut = whole[: whole.index("Reads the") + 6]
    kept = translate.parse(cut, texts, "en")
    assert kept == {texts[0]: 'Computes the "refund" amount', texts[1]: "Runs the tests"}


def test_the_estimate_expects_a_shorter_answer_in_english_and_a_longer_one_in_korean():
    korean, english = ["환불 금액이 어디서 계산되는지 찾기 위해"] * 20, ["To find where the refund amount is computed"] * 20
    to_english, to_korean = translate.estimate(korean, "en"), translate.estimate(english, "ko")
    assert to_english["output"] < to_english["input"]
    assert to_korean["output"] > sum(translate.tokens(text) + 8 for text in english)

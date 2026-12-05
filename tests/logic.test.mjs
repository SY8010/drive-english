import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalize, keywords, fallbackJudge } from '../js/judge.js';
import { pickSentences, DrillQueue } from '../js/drill.js';
import { parseCommand } from '../js/speech.js';

const all = JSON.parse(readFileSync(new URL('../data/sentences.json', import.meta.url), 'utf8'));
function seeded(seed) { let s = seed; return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; }; }

test('문장 자료: 300개, 소재 150/90/60, 수준별 60개, id 중복 없음', () => {
  assert.equal(all.length, 300);
  const by = k => all.reduce((m, s) => (m[s[k]] = (m[s[k]] || 0) + 1, m), {});
  assert.deepEqual(by('topic'), { travel: 150, daily: 90, work: 60 });
  assert.deepEqual(by('level'), { 1: 60, 2: 60, 3: 60, 4: 60, 5: 60 });
  assert.equal(new Set(all.map(s => s.id)).size, 300);
});

test('정규화: 줄임말·숫자·기호', () => {
  assert.equal(normalize("I'd like a wake-up call at 6 tomorrow."), 'i would like a wake up call at six tomorrow');
  assert.equal(normalize("What's the Wi-Fi password?"), 'what is the wifi password');
  assert.equal(normalize("I can't sleep"), 'i can not sleep');
});

test('예비 판정: 같은 문장·인식 표기 차이는 통과', () => {
  assert.equal(fallbackJudge("I'd like to check in, please.", 'I would like to check in please').exact, true);
  assert.equal(fallbackJudge("I'm staying for two nights.", "I'm staying for 2 nights").pass, true);
  assert.equal(fallbackJudge('Where is the nearest subway station?', 'where is the nearest subway station').pass, true);
});

test('예비 판정: 조금 다른 표현은 통과, 엉뚱한 말·무응답은 실패', () => {
  assert.equal(fallbackJudge('Can I change to a quieter room, please?', 'could I change my room to a quieter one').pass, true);
  assert.equal(fallbackJudge('My flight was delayed by two hours.', 'the weather is nice today').pass, false);
  assert.equal(fallbackJudge('My flight was delayed by two hours.', '').pass, false);
  assert.equal(fallbackJudge('My flight was delayed by two hours.', 'my flight').pass, false);
});

test('모든 모범 문장은 자기 자신으로 통과하고 핵심 단어가 있음', () => {
  for (const s of all) {
    assert.ok(keywords(s.en).length >= 1, s.en);
    assert.equal(fallbackJudge(s.en, s.en).exact, true, s.en);
  }
});

test('음성 명령: 발화 전체가 같을 때만', () => {
  assert.equal(parseCommand('Repeat.'), 'repeat');
  assert.equal(parseCommand('skip'), 'skip');
  assert.equal(parseCommand('Next.'), 'next');
  assert.equal(parseCommand("Let's talk"), 'talk');
  assert.equal(parseCommand('stop session'), 'stop');
  assert.equal(parseCommand('could you repeat that'), null);
  assert.equal(parseCommand("let's talk about the schedule for a minute"), null);
});

test('문장 고르기: 소재 비율 5:3:2, 현재 수준 우선, 중복 없음', () => {
  const p = pickSentences(all, 2, 40, seeded(1));
  assert.equal(p.length, 40);
  assert.equal(new Set(p.map(s => s.id)).size, 40);
  assert.equal(p.filter(s => s.topic === 'travel').length, 20);
  assert.equal(p.filter(s => s.topic === 'daily').length, 12);
  assert.equal(p.filter(s => s.topic === 'work').length, 8);
  assert.ok(p.every(s => s.level === 2));
  const big = pickSentences(all, 2, 90, seeded(2));
  assert.equal(big.length, 90);
  assert.equal(big[0].level, 2);
  assert.ok(big.every(s => s.level >= 1 && s.level <= 3));
});

test('실패한 문장은 3~5문장 뒤에 한 번만 다시 나옴', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const q = new DrillQueue(pickSentences(all, 2, 20, seeded(seed)), seeded(seed + 100));
    const first = q.next();
    q.report(first, false);
    let gap = 0, cur;
    while ((cur = q.next()) && cur.id !== first.id) { q.report(cur, true); gap++; }
    assert.ok(cur, '다시 나와야 함');
    assert.ok(gap >= 3 && gap <= 5, 'gap=' + gap);
    q.report(cur, false); // 두 번째 실패는 다시 넣지 않음
    let again = false, c;
    while ((c = q.next())) { if (c.id === first.id) again = true; q.report(c, true); }
    assert.equal(again, false);
    const st = q.stats();
    assert.equal(st.asked, 20); assert.equal(st.passed, 19); assert.deepEqual(st.failedIds, [first.id]);
  }
});

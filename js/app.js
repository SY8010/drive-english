// 세션 진행(구간 전환, 타이머). 1단계: 드릴만.
import { VERSION } from './version.js';
import { configure, speak, listen, stopSpeaking, stopListening, parseCommand, listenSupported } from './speech.js';
import { judge } from './judge.js';
import { pickSentences, DrillQueue } from './drill.js';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const FLAGS = {
  demo: params.has('demo'),    // API 키 없이 동작(1단계는 항상 예비 판정)
  fast: params.has('fast'),    // 구간 시간 1/5
  debug: params.has('debug'),  // 화면 아래에 오류·인식 결과 표시
  mute: params.has('mute'),    // 소리 없이 진행(자동 점검용)
};
const CONFIG = {
  level: 2,                 // 시작 수준 (2단계부터 저장·자동 조정)
  waitMs: 20000,            // 말을 시작할 때까지 기다리는 시간 (2단계부터 자동 조정)
  tailMs: 2000,             // 말하다 멈춰도 이만큼은 더 기다림
  lookMs: 1500,             // 정답을 들려준 뒤 잠깐 볼 시간
  shadowWaitMs: 5000,       // 따라 말하기: 이만큼 조용하면 다음으로
  shadowMax: 5,             // 따라 말하기 최대 횟수
  recallWaitMs: 10000,      // 안 보고 다시 말하기: 말을 시작할 때까지 기다리는 시간
  sessionMin: 20,
  drillShare: 0.75,         // 20분 중 드릴 15분
};
const drillMs = () => CONFIG.sessionMin * CONFIG.drillShare * 60000 * (FLAGS.fast ? 0.2 : 1);

/* ---------- 기록(디버그) ---------- */
const logLines = [];
function log(msg) {
  const t = new Date().toTimeString().slice(0, 8);
  logLines.push(t + ' ' + msg);
  if (logLines.length > 200) logLines.shift();
  if (FLAGS.debug) { const d = $('debug'); d.textContent = logLines.join('\n'); d.scrollTop = d.scrollHeight; }
}
window.addEventListener('error', e => log('오류: ' + e.message + ' @' + String(e.filename).split('/').pop() + ':' + e.lineno));
window.addEventListener('unhandledrejection', e => log('오류(비동기): ' + (e.reason && e.reason.message || e.reason)));

/* ---------- 화면 ---------- */
function show(id) { for (const s of ['home', 'session', 'done']) $(s).hidden = s !== id; }
function setStatus(text, cls) { const el = $('status'); el.textContent = text; el.className = 'status ' + (cls || ''); }
function setAnswer(text) {
  const el = $('answer');
  el.classList.remove('ko');
  el.textContent = text || '';
  const n = (text || '').length;
  const vw = n <= 20 ? 12 : n <= 40 ? 10 : n <= 70 ? 8 : n <= 110 ? 6.6 : 5.6;
  const base = Math.min(window.innerWidth, 420) / 100; // PC에서는 폰 폭 기준
  el.style.fontSize = (vw * base) + 'px';
}
// 한국어 문제 자막(영어 정답 자리에 크게)
function setQuestion(text) { setAnswer(text); $('answer').classList.add('ko'); }
function setSub(html) { $('sub').innerHTML = html || ''; }
const sleep = ms => new Promise(r => setTimeout(r, ms));
function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function showKeyboard() {
  const form = $('kbd');
  form.hidden = false;
  configure({ keyboard: { form, input: $('kbdInput') } });
}

/* ---------- 화면 켜 두기 ---------- */
let wakeLock = null, running = false;
async function acquireWake() {
  try {
    if ('wakeLock' in navigator) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => log('화면 켜 두기 풀림'));
    } else log('이 브라우저는 화면 켜 두기를 지원하지 않음');
  } catch (e) { log('화면 켜 두기 실패: ' + e.message); }
}
function releaseWake() { try { wakeLock && wakeLock.release(); } catch (e) { /* 무시 */ } wakeLock = null; }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && running) acquireWake(); });

/* ---------- 세션 ---------- */
let sentences = null;
let stopRequested = false;
let session = null;

async function loadSentences() {
  if (sentences) return sentences;
  const res = await fetch('data/sentences.json');
  if (!res.ok) throw new Error('문장 자료를 불러오지 못함 (' + res.status + ')');
  sentences = await res.json();
  return sentences;
}

function updateTop() {
  if (!session) return;
  const left = Math.max(0, session.endAt - Date.now());
  const m = Math.floor(left / 60000), s = Math.floor(left % 60000 / 1000);
  $('timeLeft').textContent = m + ':' + String(s).padStart(2, '0');
  const st = session.queue.stats();
  $('count').textContent = '통과 ' + st.passed + ' / ' + st.asked;
}

// 답을 들음. 명령어(repeat/skip/stop session/let's talk)도 여기서 처리.
async function hearAnswer(item) {
  for (;;) {
    setStatus('말하세요', 'speak');
    const r = await listen({ startTimeout: CONFIG.waitMs, tailMs: CONFIG.tailMs });
    if (r.cancelled || stopRequested) return { stop: true };
    const cmd = parseCommand(r.text);
    if (cmd) log('명령: ' + cmd);
    if (cmd === 'repeat') { setStatus('문제 듣기', 'ask'); setQuestion(item.ko); await speak(item.ko, 'ko-KR'); if (stopRequested) return { stop: true }; continue; }
    if (cmd === 'skip' || cmd === 'next') return { text: '', skipped: true };
    if (cmd === 'stop' || cmd === 'talk') { stopRequested = true; return { stop: true }; } // 역할극은 4단계에서 연결
    log(r.timedOut ? '대기 시간 지남' : '인식: ' + r.text);
    return { text: r.text, timedOut: r.timedOut };
  }
}

async function runItem(item) {
  // 1. 한국어 문제: 소리 + 자막
  setAnswer(''); setSub('');
  setStatus('문제 듣기', 'ask');
  setQuestion(item.ko);
  log('문제 ' + item.id + ': ' + item.ko);
  await speak(item.ko, 'ko-KR');
  if (stopRequested) return;

  // 2~3. 사용자 답
  const heard = await hearAnswer(item);
  if (heard.stop) return;

  // 4. 판정
  setStatus('판정 중', 'judge');
  const res = heard.text ? await judge(item, heard.text) : { pass: false, exact: false, ratio: 0 };
  log('판정: ' + (res.pass ? '통과' : '실패') + (heard.text ? ' (겹침 ' + Math.round(res.ratio * 100) + '%)' : ''));

  // 5. 모범 문장: 소리 + 화면에 크게
  setStatus(res.pass ? '통과' : '정답', res.pass ? 'pass' : 'fail');
  setAnswer(item.en);
  setSub((heard.text ? '내가 한 말: <b>' + esc(heard.text) + '</b><br>' : '') + esc(item.ko));
  if (res.exact) await speak('Perfect.', 'en-US');
  else if (res.pass) await speak('Good.', 'en-US');
  if (stopRequested) return;
  await speak(item.en, 'en-US');
  if (stopRequested) return;
  await sleep(CONFIG.lookMs);
  // 6. 따라 말하기 (판정하지 않음). 말할 때마다 다시 기다려 주고, 조용하면 다음으로.
  //    "repeat" 정답 다시 듣기 · "next" 바로 다음 문장
  for (let n = 0; n < CONFIG.shadowMax && !stopRequested; n++) {
    setStatus('따라 말하기', 'speak');
    const r = await listen({ startTimeout: CONFIG.shadowWaitMs, idleMs: 2500, tailMs: 1200, maxMs: 20000 });
    setSub(esc(item.ko));
    if (r.cancelled || stopRequested) return;
    const cmd = parseCommand(r.text);
    if (cmd === 'stop' || cmd === 'talk') { stopRequested = true; return; }
    if (cmd === 'repeat') { setStatus('정답', res.pass ? 'pass' : 'fail'); await speak(item.en, 'en-US'); continue; }
    if (cmd === 'next' || cmd === 'skip' || r.timedOut || !r.text) break;
  }
  if (stopRequested) return;
  // 7. 안 보고 한 번 더: 영어를 가리고 한국어만 보고 다시 말함. 못 하면 정답을 한 번 더 듣고 따라 함.
  for (let n = 0; n < 2 && !stopRequested; n++) {
    setStatus('안 보고 한 번 더', 'speak');
    setQuestion(item.ko); setSub('');
    const r = await listen({ startTimeout: CONFIG.recallWaitMs, tailMs: CONFIG.tailMs });
    if (r.cancelled || stopRequested) return;
    const cmd = parseCommand(r.text);
    if (cmd === 'stop' || cmd === 'talk') { stopRequested = true; return; }
    if (cmd === 'next' || cmd === 'skip') break;
    const again = cmd === 'repeat' ? { pass: false } : (r.text ? await judge(item, r.text) : { pass: false });
    if (!cmd) log('다시 말하기: ' + (r.text || '(무응답)') + ' → ' + (again.pass ? '통과' : '실패'));
    setStatus(again.pass ? '통과' : '정답', again.pass ? 'pass' : 'fail');
    setAnswer(item.en);
    setSub((r.text && !cmd ? '내가 한 말: <b>' + esc(r.text) + '</b><br>' : '') + esc(item.ko));
    if (again.pass) { await sleep(CONFIG.lookMs); break; }
    await speak(item.en, 'en-US');
    if (stopRequested) return;
    setStatus('따라 말하기', 'speak');
    const sh = await listen({ startTimeout: CONFIG.shadowWaitMs, idleMs: 2500, tailMs: 1200, maxMs: 20000 });
    if (sh.cancelled || stopRequested) return;
    const c2 = parseCommand(sh.text);
    if (c2 === 'stop' || c2 === 'talk') { stopRequested = true; return; }
    if (c2 === 'next' || c2 === 'skip') break;
  }
  if (stopRequested) return;
  session.queue.report(item, res.pass);
  updateTop();
}

async function runSession() {
  if (running) return;
  running = true; stopRequested = false;
  $('homeMsg').textContent = '';
  let timer = null;
  try {
    const all = await loadSentences();
    const picked = pickSentences(all, CONFIG.level, 120);
    session = { queue: new DrillQueue(picked), endAt: Date.now() + drillMs() };
    show('session'); setAnswer(''); setSub(''); updateTop();
    await acquireWake();
    timer = setInterval(updateTop, 500);
    log('세션 시작 · 수준 ' + CONFIG.level + ' · 드릴 ' + Math.round(drillMs() / 60000) + '분' + (FLAGS.fast ? ' (fast)' : ''));
    setStatus('시작', 'ask');
    await speak("Let's start.", 'en-US');
    while (!stopRequested && Date.now() < session.endAt) {
      const item = session.queue.next();
      if (!item) break;
      await runItem(item);
    }
    if (!stopRequested) { setStatus('끝', 'pass'); setAnswer(''); setSub(''); await speak("Time's up. Good job.", 'en-US'); }
  } catch (e) {
    log('세션 오류: ' + e.message);
    $('homeMsg').textContent = '문제가 생겼어요: ' + e.message;
  } finally {
    clearInterval(timer);
    stopSpeaking(); stopListening(); releaseWake();
    running = false;
    showDone();
  }
}

function showDone() {
  if (!session) { show('home'); return; }
  const st = session.queue.stats();
  if (!st.asked) { show('home'); return; }
  const rate = Math.round(st.passed / st.asked * 100);
  $('doneStats').textContent = st.asked + '문장 중 ' + st.passed + '문장 통과 (' + rate + '%)';
  const byId = new Map(sentences.map(s => [s.id, s]));
  $('doneList').innerHTML = st.failedIds.length
    ? st.failedIds.map(id => byId.get(id)).map(s => '<div class="item"><div class="en">' + esc(s.en) + '</div><div class="ko">' + esc(s.ko) + '</div></div>').join('')
    : '<div class="item"><div class="ko">막힌 문장이 없어요.</div></div>';
  show('done');
}

/* ---------- 시작 ---------- */
function init() {
  $('ver').textContent = VERSION + (FLAGS.demo ? ' · demo' : '') + (FLAGS.fast ? ' · fast' : '');
  $('debug').hidden = !FLAGS.debug;
  configure({
    mute: FLAGS.mute, log,
    onInterim: t => setSub('<b>' + esc(t) + '</b>'),
    onMicBlocked: () => { showKeyboard(); setSub('마이크를 쓸 수 없어요. 주소창 왼쪽 자물쇠 → 권한 → 마이크 허용 후 새로고침하세요.'); },
  });
  const tags = ['수준 ' + CONFIG.level, '드릴 ' + Math.round(drillMs() / 60000) + '분'];
  $('plan').textContent = tags.join(' · ');
  if (FLAGS.demo || FLAGS.debug || params.has('kbd') || !listenSupported()) showKeyboard();
  if (!listenSupported()) $('homeMsg').textContent = '이 브라우저는 음성 인식을 지원하지 않아요. 안드로이드 크롬으로 열어 주세요. (지금은 키보드 입력만 됩니다)';
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.getVoices(); // 음성 목록 미리 불러오기
  $('startBtn').addEventListener('click', runSession);
  $('stopBtn').addEventListener('click', () => { stopRequested = true; stopSpeaking(); stopListening(); });
  $('againBtn').addEventListener('click', () => show('home'));
  loadSentences().catch(e => { log(e.message); $('homeMsg').textContent = e.message; });
  log('준비됨 · ' + VERSION + ' · 음성 인식 ' + (listenSupported() ? '가능' : '불가'));
}
init();

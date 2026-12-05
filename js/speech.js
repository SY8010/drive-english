// 듣기(음성 인식)·말하기(음성 합성)·음성 명령.
// 듣기와 말하기는 절대 겹치지 않게 순서대로만 부름(스피커 소리를 마이크가 다시 듣는 문제 방지).
const opts = {
  mute: false,        // 소리 없이 넘어감(자동 점검용)
  enRate: 1.0,        // 영어 재생 속도
  koRate: 1.1,
  keyboard: null,     // { form, input } 테스트용 키보드 입력
  micBlocked: false,
  log: () => {},
  onInterim: () => {},
  onMicBlocked: () => {},
};
export function configure(o) { Object.assign(opts, o); }

const COMMANDS = { 'next': 'next', 'repeat': 'repeat', 'skip': 'skip', "let's talk": 'talk', 'lets talk': 'talk', 'let us talk': 'talk', 'stop session': 'stop' };
// 발화 전체가 명령어와 같을 때만 명령으로 봄
export function parseCommand(text) {
  const t = String(text || '').toLowerCase().replace(/[’‘`]/g, "'").replace(/[^a-z' ]/g, ' ').replace(/\s+/g, ' ').trim();
  return COMMANDS[t] || null;
}

function recognitionClass() {
  return typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition || null) : null;
}
export function listenSupported() { return !!recognitionClass(); }

/* ---------- 말하기 ---------- */
let cancelSpeak = null;
let currentUtterance = null; // 참조를 잡아 두지 않으면 끝남 신호가 안 오는 크롬 문제가 있음

function pickVoice(synth, lang) {
  const want = lang.toLowerCase();
  const voices = synth.getVoices().map(v => ({ v, l: v.lang.toLowerCase().replace('_', '-') }));
  const hit = voices.find(x => x.l === want && x.v.localService) || voices.find(x => x.l === want) ||
    voices.find(x => x.l.slice(0, 2) === want.slice(0, 2));
  return hit ? hit.v : null;
}

export function speak(text, lang = 'en-US') {
  return new Promise(resolve => {
    const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
    if (!text) { resolve(); return; }
    let done = false, guard = null;
    function fin() {
      if (done) return;
      done = true; clearTimeout(guard); cancelSpeak = null; currentUtterance = null;
      setTimeout(resolve, 120); // 소리가 완전히 끝난 뒤 듣기를 시작하도록 잠깐 둠
    }
    cancelSpeak = () => { try { synth && synth.cancel(); } catch (e) { /* 무시 */ } fin(); };
    if (opts.mute || !synth) { guard = setTimeout(fin, 100); return; }
    const isEn = lang.toLowerCase().startsWith('en');
    const rate = isEn ? opts.enRate : opts.koRate;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang; u.rate = rate;
    const voice = pickVoice(synth, lang);
    if (voice) u.voice = voice;
    u.onend = fin;
    u.onerror = e => { opts.log('말하기 오류: ' + (e.error || '알 수 없음')); fin(); };
    // 끝남 신호가 안 오는 경우를 대비한 안전 시간
    guard = setTimeout(() => { opts.log('말하기 끝남 신호 없음 → 넘어감'); fin(); }, 3000 + text.length * (isEn ? 110 : 260) / rate);
    currentUtterance = u;
    try {
      if (synth.speaking || synth.pending) synth.cancel();
      synth.speak(u);
    } catch (e) { opts.log('말하기 실패: ' + e.message); fin(); }
  });
}
export function stopSpeaking() { if (cancelSpeak) cancelSpeak(); }

/* ---------- 듣기 ---------- */
let cancelListen = null;

function joinResults(results) {
  let acc = '', allFinal = true;
  for (let i = 0; i < results.length; i++) {
    const t = results[i][0].transcript.trim();
    if (!results[i].isFinal) allFinal = false;
    if (!t) continue;
    // 안드로이드 크롬은 앞 내용을 포함한 결과를 또 주는 경우가 있어 겹치면 바꿔 넣음
    if (acc && t.toLowerCase().startsWith(acc.toLowerCase())) acc = t;
    else acc = acc ? acc + ' ' + t : t;
  }
  return { text: acc, allFinal };
}

// startTimeout 안에 말을 시작하지 않으면 timedOut. 말을 시작하면 끝날 때까지 기다림.
// tailMs: 한 마디가 끝난 뒤에도 이만큼은 더 기다림(말하다가 잠깐 멈추고 생각할 시간).
export function listen({ startTimeout = 5000, idleMs = 3500, tailMs = 2000, maxMs = 40000 } = {}) {
  return new Promise(resolve => {
    const SR = recognitionClass();
    const kb = opts.keyboard;
    let rec = null, done = false, started = false, text = '';
    let tStart = null, tIdle = null, tMax = null, tRestart = null;

    function fin(res) {
      if (done) return;
      done = true;
      clearTimeout(tStart); clearTimeout(tIdle); clearTimeout(tMax); clearTimeout(tRestart);
      cancelListen = null;
      if (rec) { rec.onresult = rec.onend = rec.onerror = null; try { rec.abort(); } catch (e) { /* 무시 */ } }
      if (kb) { kb.input.removeEventListener('input', onType); kb.form.removeEventListener('submit', onSubmit); kb.input.value = ''; }
      resolve(Object.assign({ text: '', timedOut: false, cancelled: false }, res));
    }
    function markStarted() { if (!started) { started = true; clearTimeout(tStart); } }
    function onType() {
      if (kb.input.value.trim()) { markStarted(); clearTimeout(tIdle); clearTimeout(tMax); }
    }
    function onSubmit(e) {
      e.preventDefault();
      const v = kb.input.value.trim();
      if (v) fin({ text: v });
    }
    function startRec() {
      if (done || !SR || opts.micBlocked) return;
      rec = new SR();
      rec.lang = 'en-US'; rec.interimResults = true; rec.continuous = true; rec.maxAlternatives = 1;
      rec.onresult = e => {
        const r = joinResults(e.results);
        if (!r.text) return;
        text = r.text; markStarted(); opts.onInterim(text);
        clearTimeout(tIdle);
        tIdle = setTimeout(() => fin({ text }), r.allFinal ? tailMs : idleMs);
      };
      rec.onerror = e => {
        if (e.error !== 'no-speech' && e.error !== 'aborted') opts.log('듣기 오류: ' + e.error);
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
          opts.micBlocked = true; opts.onMicBlocked();
          if (!opts.keyboard) fin({ timedOut: true, error: e.error });
        }
      };
      // 인식은 예고 없이 끊김 → 아직 답을 못 받았으면 다시 시작
      rec.onend = () => {
        if (done) return;
        if (text) fin({ text });
        else tRestart = setTimeout(startRec, 200);
      };
      try { rec.start(); } catch (e) { opts.log('듣기 시작 실패: ' + e.message); }
    }

    cancelListen = () => fin({ cancelled: true });
    tStart = setTimeout(() => fin({ timedOut: true }), startTimeout);
    tMax = setTimeout(() => fin({ text, timedOut: !text }), maxMs);
    if (kb) { kb.input.addEventListener('input', onType); kb.form.addEventListener('submit', onSubmit); }
    startRec();
  });
}
export function stopListening() { if (cancelListen) cancelListen(); }

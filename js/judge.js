// 판정. 1단계는 예비 판정(핵심 단어 겹침)만 사용. 3단계에서 Gemini 판정을 앞에 붙임.
const CONTRACTIONS = [
  [/\bo'clock\b/g, 'oclock'], [/\blet's\b/g, 'let us'], [/\bcan't\b/g, 'can not'], [/\bwon't\b/g, 'will not'],
  [/n't\b/g, ' not'], [/'re\b/g, ' are'], [/'ve\b/g, ' have'], [/'ll\b/g, ' will'], [/'d\b/g, ' would'], [/'m\b/g, ' am'],
  [/\b(it|that|there|what|where|he|she|here|who|how)'s\b/g, '$1 is'], [/'s\b/g, ''],
];
const NUMBERS = { 0: 'zero', 1: 'one', 2: 'two', 3: 'three', 4: 'four', 5: 'five', 6: 'six', 7: 'seven', 8: 'eight', 9: 'nine',
  10: 'ten', 11: 'eleven', 12: 'twelve', 20: 'twenty', 30: 'thirty', 40: 'forty', 50: 'fifty' };
const STOP = new Set(('a an the to of is are am was were be been do does did will would could can please i you me my your ' +
  'it this that there in on at for and so but or have has had with us we our').split(' '));

export function normalize(text) {
  let t = String(text || '').toLowerCase().replace(/[’‘`]/g, "'").replace(/wi-fi/g, 'wifi').replace(/-/g, ' ');
  for (const [re, to] of CONTRACTIONS) t = t.replace(re, to);
  t = t.replace(/[^a-z0-9 ]/g, ' ').replace(/\b\d+\b/g, n => NUMBERS[Number(n)] || n);
  return t.replace(/\s+/g, ' ').trim();
}

function stem(w) {
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 4 && w.endsWith('es')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

export function keywords(text) {
  const out = [];
  for (const w of normalize(text).split(' ')) {
    if (!w || STOP.has(w)) continue;
    const s = stem(w);
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

export const FALLBACK_PASS_RATIO = 0.6;

// 모범 문장의 핵심 단어 중 사용자가 말한 비율로 판정
export function fallbackJudge(model, user) {
  const nm = normalize(model), nu = normalize(user);
  if (!nu) return { pass: false, ratio: 0, exact: false, better: null, source: 'fallback' };
  const exact = nm === nu;
  const mk = keywords(model), uk = new Set(keywords(user));
  const ratio = mk.length ? mk.filter(k => uk.has(k)).length / mk.length : (exact ? 1 : 0);
  return { pass: exact || ratio >= FALLBACK_PASS_RATIO, ratio, exact, better: null, source: 'fallback' };
}

// 앱에서 부르는 입구. 지금은 예비 판정만.
export function judge(item, userText) {
  return Promise.resolve(fallbackJudge(item.en, userText));
}

// tools/sentences.txt → data/sentences.json (수와 비율도 함께 점검)
import { readFileSync, writeFileSync } from 'node:fs';
const root = new URL('..', import.meta.url);
const lines = readFileSync(new URL('tools/sentences.txt', root), 'utf8').split('\n')
  .map(l => l.trim()).filter(l => l && !l.startsWith('#'));
const count = {}; const out = []; const seen = new Set(); let bad = 0;
for (const line of lines) {
  const p = line.split('|');
  if (p.length !== 4) { console.error('형식 오류:', line); bad++; continue; }
  const level = Number(p[0]), topic = p[1], ko = p[2].trim(), en = p[3].trim();
  if (!(level >= 1 && level <= 5) || !['travel', 'daily', 'work'].includes(topic) || !ko || !en) { console.error('값 오류:', line); bad++; continue; }
  if (seen.has(en)) { console.error('중복:', en); bad++; }
  seen.add(en);
  const key = level + topic; count[key] = (count[key] || 0) + 1;
  out.push({ id: 's' + level + topic[0] + String(count[key]).padStart(2, '0'), ko, en, level, topic });
  const words = en.split(/\s+/).length;
  const range = { 1: [4, 7], 2: [6, 9], 3: [9, 14], 4: [12, 19], 5: [10, 26] }[level];
  if (words < range[0] || words > range[1]) console.warn(`길이 확인(수준 ${level}, ${words}단어): ${en}`);
  if (level === 5 && en.split(/[.?!]\s/).length < 2) console.warn('수준 5인데 한 문장:', en);
}
console.log('합계', out.length, JSON.stringify(count));
if (bad) process.exit(1);
writeFileSync(new URL('data/sentences.json', root), '[\n' + out.map(o => JSON.stringify(o)).join(',\n') + '\n]\n');

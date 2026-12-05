// 드릴 문장 고르기와 세션 안 다시 출제. (저장·템포·난도 조정은 2단계)
export const TOPIC_WEIGHTS = { travel: 0.5, daily: 0.3, work: 0.2 };

export function shuffle(arr, rng = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

// 현재 수준 문장을 소재 비율(5:3:2)대로 고름. 모자라면 가까운 수준에서 채움.
export function pickSentences(all, level, count, rng = Math.random) {
  const quota = { travel: Math.round(count * TOPIC_WEIGHTS.travel), daily: Math.round(count * TOPIC_WEIGHTS.daily) };
  quota.work = count - quota.travel - quota.daily;
  const levels = [level, level - 1, level + 1, level - 2, level + 2, level - 3, level + 3, level - 4, level + 4].filter(l => l >= 1 && l <= 5);
  const groups = [];
  for (const topic of Object.keys(quota)) {
    let pool = [];
    for (const l of levels) pool = pool.concat(shuffle(all.filter(s => s.topic === topic && s.level === l), rng));
    groups.push(pool.slice(0, quota[topic]));
  }
  // 현재 수준 문장이 먼저 나오도록, 소재는 섞어서 배열
  const picked = groups.reduce((a, g) => a.concat(g), []);
  const order = new Map(levels.map((l, i) => [l, i]));
  return shuffle(picked, rng).sort((a, b) => order.get(a.level) - order.get(b.level));
}

export class DrillQueue {
  constructor(items, rng = Math.random) {
    this.q = items.slice();
    this.rng = rng;
    this.retried = new Set();
    this.results = [];
  }
  next() { return this.q.shift() || null; }
  // 실패한 문장은 3~5문장 뒤에 한 번만 다시 출제
  report(item, pass) {
    const retry = this.retried.has(item.id);
    this.results.push({ id: item.id, pass, retry });
    if (!pass && !retry) {
      this.retried.add(item.id);
      const gap = 3 + Math.floor(this.rng() * 3);
      this.q.splice(Math.min(gap, this.q.length), 0, item);
    }
  }
  stats() {
    const first = this.results.filter(r => !r.retry);
    const passed = first.filter(r => r.pass).length;
    return { asked: first.length, passed, failedIds: first.filter(r => !r.pass).map(r => r.id) };
  }
}

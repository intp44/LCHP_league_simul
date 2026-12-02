// 개인 데이터: 경기 결과(matches) 기준으로 사람 단위 통계를 낸다. 팀장도 그 팀의 한 명으로 센다.
// 순수 함수 (화면/Firebase 무관)

const arr = (v) => (v == null ? [] : Array.isArray(v) ? v.filter((x) => x != null) : Object.values(v));
const key = (n) => String(n || '').trim();
const pairKey = (x, y) => (x < y ? `${x}\u0000${y}` : `${y}\u0000${x}`);

import { toStdArchives } from './stats-calc.js';

export function computePeople(rawArchives) {
  const archives = toStdArchives(rawArchives); // 몸값은 1000골드 기준 환산
  const games = Object.entries(archives || {})
    .map(([id, a]) => ({ id, ...a, teams: arr(a.teams).map((t) => ({ ...t, members: arr(t.members) })) }))
    .filter((g) => g.teams.length)
    .sort((a, b) => (a.endedAt || 0) - (b.endedAt || 0));

  const people = new Map();
  const P = (name) => {
    const k = key(name);
    if (!people.has(k))
      people.set(k, {
        name: k, apps: 0, capApps: 0, titles: 0, finals: 0,
        w: 0, l: 0, sf: 0, sa: 0, capW: 0, capL: 0, memW: 0, memL: 0,
        finW: 0, finL: 0, prices: [], seq: [], // seq: 경기 순서대로 1(승)/0(패)
        log: [], // 경기 기록
      });
    return people.get(k);
  };
  const together = new Map(); // 같은 팀 {w, l, n}
  const versus = new Map(); // 맞대결 {[이름]: 승수, n}
  const allMatches = [];

  games.forEach((g, gi) => {
    const pname = (pid) => key(g.players?.[pid]?.name || pid);
    const roster = new Map(); // 팀 번호 → [{name, cap, price}]
    for (const t of g.teams) {
      const list = [];
      if (key(t.captain)) list.push({ name: key(t.captain), cap: true });
      for (const m of t.members) list.push({ name: pname(m.pid), cap: false, price: m.random || m.pre ? null : m.price || 0 });
      roster.set(t.i, { team: t, list });
      for (const x of list) {
        const s = P(x.name);
        s.apps++;
        if (x.cap) s.capApps++;
        if (x.price != null) s.prices.push(x.price);
        if (typeof g.winner === 'number' && g.winner === t.i) s.titles++;
      }
    }
    const finalists = new Set();
    for (const m of arr(g.matches)) {
      if (m.sa === m.sb || !roster.has(m.a) || !roster.has(m.b)) continue;
      const wi = m.sa > m.sb ? m.a : m.b;
      const li = wi === m.a ? m.b : m.a;
      const W = roster.get(wi);
      const L = roster.get(li);
      const ws = Math.max(m.sa, m.sb);
      const ls = Math.min(m.sa, m.sb);
      if (m.final) (finalists.add(wi), finalists.add(li));
      allMatches.push({ game: gi + 1, final: !!m.final, w: W.team.name, l: L.team.name, ws, ls, wl: W.list.map((x) => x.name), ll: L.list.map((x) => x.name) });
      const apply = (side, won, opp) => {
        for (const x of side.list) {
          const s = P(x.name);
          won ? s.w++ : s.l++;
          s.sf += won ? ws : ls;
          s.sa += won ? ls : ws;
          if (x.cap) won ? s.capW++ : s.capL++;
          else won ? s.memW++ : s.memL++;
          if (m.final) won ? s.finW++ : s.finL++;
          s.seq.push(won ? 1 : 0);
          s.log.push({ game: gi + 1, final: !!m.final, won, my: side.team.name, opp: opp.team.name, score: won ? `${ws}:${ls}` : `${ls}:${ws}`, cap: x.cap, mates: side.list.map((y) => y.name).filter((n) => n !== x.name), foes: opp.list.map((y) => y.name) });
        }
        // 같은 팀 조합
        for (let i = 0; i < side.list.length; i++)
          for (let j = i + 1; j < side.list.length; j++) {
            const k = pairKey(side.list[i].name, side.list[j].name);
            const r = together.get(k) || { w: 0, l: 0 };
            won ? r.w++ : r.l++;
            together.set(k, r);
          }
      };
      apply(W, true, L);
      apply(L, false, W);
      for (const x of W.list)
        for (const y of L.list) {
          const k = pairKey(x.name, y.name);
          const r = versus.get(k) || { n: 0 };
          r.n++;
          r[x.name] = (r[x.name] || 0) + 1;
          versus.set(k, r);
        }
    }
    for (const ti of finalists) for (const x of roster.get(ti).list) P(x.name).finals++;
  });

  const streak = (seq) => {
    let best = 0, cur = 0;
    for (const v of seq) (cur = v ? cur + 1 : 0), (best = Math.max(best, cur));
    let now = 0;
    const last = seq[seq.length - 1];
    for (let i = seq.length - 1; i >= 0 && seq[i] === last; i--) now++;
    return { best, now: seq.length ? (last ? now : -now) : 0 };
  };
  const rate = (w, l) => (w + l ? w / (w + l) : null);
  const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

  const rows = [...people.values()]
    .map((s) => ({ ...s, n: s.w + s.l, rate: rate(s.w, s.l), capRate: rate(s.capW, s.capL), memRate: rate(s.memW, s.memL), avgPrice: avg(s.prices), streak: streak(s.seq) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ko'));

  const pairList = (map, fn) => [...map.entries()].map(([k, r]) => fn(k.split('\u0000'), r));
  const duos = pairList(together, ([a, b], r) => ({ a, b, w: r.w, l: r.l, n: r.w + r.l, rate: rate(r.w, r.l) }));
  const rivals = pairList(versus, ([a, b], r) => ({ a, b, n: r.n, aw: r[a] || 0, bw: r[b] || 0 }));

  return {
    games: games.length,
    matchGames: games.filter((g) => arr(g.matches).length).length,
    matches: allMatches,
    people: rows,
    byName: new Map(rows.map((r) => [r.name, r])),
    duos,
    rivals,
    together(a, b) {
      const r = together.get(pairKey(key(a), key(b)));
      return r ? { w: r.w, l: r.l, n: r.w + r.l, rate: rate(r.w, r.l) } : { w: 0, l: 0, n: 0, rate: null };
    },
    versus(a, b) {
      const r = versus.get(pairKey(key(a), key(b)));
      return r ? { n: r.n, aw: r[key(a)] || 0, bw: r[key(b)] || 0 } : { n: 0, aw: 0, bw: 0 };
    },
  };
}

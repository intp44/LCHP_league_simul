// 자동 속보: 본선 보관함에서 기삿거리를 찾아 미리 써둔 문장 틀에 끼워 넣는다 (LLM 없음).
import { toStdArchives } from './stats-calc.js';
// 같은 회차에는 항상 같은 문장이 나오도록 회차 id 로 문장 틀을 고른다.

const arr = (v) => (v == null ? [] : Array.isArray(v) ? v.filter((x) => x != null) : Object.values(v));
const hash = (s) => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
const pick = (list, seed) => list[hash(seed) % list.length];
const fill = (tpl, v) => tpl.replace(/\{(\w+)\}/g, (_, k) => `<b>${esc(v[k])}</b>`);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const T = {
  winAllIn: [
    '{no}회차 우승 {team} — {cap}의 올인 승부수 적중, 남은 골드 0',
    '"한 푼도 안 남겼다" {cap}의 {team}, {no}회차 정상',
    '{team} {no}회차 우승… {cap} 팀장 {spent}골드 전액 투자의 결실',
  ],
  winSaver: [
    '{no}회차 우승 {team} — {cap}, {left}골드 남기는 짠물 경영으로 정상',
    '돈 아끼고 우승까지… {cap}의 {team}, 가장 많은 골드 남기고 {no}회차 제패',
  ],
  winPlain: ['{no}회차 우승은 {team}({cap})', '{cap} 팀장의 {team}, {no}회차 우승 트로피', '{no}회차 챔피언 {team} — {cap} 팀장 웃었다'],
  richLost: ['가장 많이 쓴 {team}({cap}) {spent}골드 쏟고도 빈손', '{cap}의 {spent}골드 투자, 우승으로 이어지지 못했다'],
  record: ['{name} {price}골드! 역대 최고 낙찰가 경신 (종전 {prev})', '신기록 — {name}, {price}골드에 {team}행. 종전 최고 {prev}', '{name} 몸값 {price}골드, 리그 역사상 가장 비싼 매물'],
  recordTie: ['{name} {price}골드, 역대 최고 낙찰가 타이 기록', '{name} {team}행 {price}골드… 최고가 기록과 어깨 나란히'],
  top: ['{no}회차 최고가는 {name} — {price}골드에 {team}행', '{name}, {price}골드로 {no}회차 몸값 1위', '이번 판 가장 비싼 선택: {team}의 {name} {price}골드'],
  bargain: ['단돈 {price}골드… {team}, {name} 영입으로 이번 판 최고 가성비', '{name} {price}골드 헐값 낙찰, {cap} 팀장 표정 관리 중', '줍줍 성공 — {cap}, {name}를 {price}골드에'],
  random: ['{name}, 유찰 끝에 0골드로 {team}행', '아무도 부르지 않았다… {name} 랜덤 배분으로 {team} 합류'],
  rise: ['{name} 몸값 급등 {a} → {b} (+{d})', '상한가 {name}, 지난번 {a}에서 {b}골드로', '{name} 주가 상승 — {a}골드에서 {b}골드로 껑충'],
  drop: ['{name} 몸값 폭락 {a} → {b} (−{d})', '하한가 {name}, {a}골드에서 {b}골드로 추락', '{name} 시세 급락… 지난번 {a}, 이번엔 {b}골드'],
  steady: ['{name} {n}회 연속 {price}골드, 시장이 인정한 적정가', '흔들림 없는 {name}, 또 {price}골드'],
  playerStreak: ['{name}, {k}회 연속 우승 팀 소속 — 우승 보증수표', '{name} 데려가면 이긴다? {k}연속 우승'],
  capStreakW: ['{cap} 팀장 {k}연승 질주', '{cap}, {k}회 연속 우승 지휘'],
  capStreakL: ['{cap} 팀장 {k}연패 늪', '{cap}, 아직 우승이 없다 — {k}연패'],
  leader: ['명장 순위 1위 {cap} (우승률 {rate})', '현재 최고의 명장은 {cap} — 우승률 {rate}'],
  leaderTie: ['명장 순위 공동 선두 {caps}', '{caps}, 명장 순위 공동 1위 경쟁'],
  snipe: ['{cap}, 마감 {sec}초 전 스나이핑으로 {name} 낙찰', '막판 {sec}초의 기적 — {cap}이(가) {name}를 낚아챘다'],
  war: ['{name} 두고 입찰 {n}회 혈전, {team}이(가) {price}골드에 승리', '{teams}팀이 달려든 {name}, {n}번의 입찰 끝에 {price}골드'],
  final: ['결승 {wteam} {score} {lteam} — {wcap} 팀장 정상', '{no}회차 결승, {wteam}이(가) {lteam}을(를) {score}로 꺾었다'],
  finalSweep: ['결승 {score} 완승! {wteam}, {lteam} 상대로 한 세트도 안 내줬다', '{wcap}의 {wteam}, 결승 {score} 셧아웃'],
  upset: ['반전 — {lgold}골드 쓴 {lteam}, {wgold}골드 {wteam}에 무릎', '골드는 거들 뿐? {wteam}({wgold}G)이 {lteam}({lgold}G) 잡았다'],
  unbeaten: ['{team} 예선 {w}전 전승, 무패 행진', '{cap}의 {team}, 결승 전까지 {w}승 0패'],
  firstAll: ['리그 본선 {n}회 누적 거래 {gold}골드 돌파', '본선 {n}회 동안 오간 골드 {gold}'],
};

/**
 * archives: Firebase archive 객체, stats: computeStats 결과
 * 반환: [{icon, html, tag}] — 가장 최근 회차 소식이 먼저
 */
export function buildHeadlines(rawArchives, stats, max = 8) {
  const archives = toStdArchives(rawArchives); // 골드는 1000골드 기준 환산
  const games = Object.entries(archives || {})
    .map(([id, a]) => ({ id, ...a, teams: arr(a.teams).map((t) => ({ ...t, members: arr(t.members) })), lots: arr(a.lots).map((l) => ({ ...l, bids: arr(l.bids) })) }))
    .filter((g) => g.teams.length)
    .sort((a, b) => (a.endedAt || 0) - (b.endedAt || 0));
  if (!games.length) return [];
  const out = [];
  const add = (icon, tpls, vars, tag, seedExtra = '') => out.push({ icon, html: fill(pick(tpls, g.id + tag + seedExtra), vars), tag });
  const g = games[games.length - 1];
  const no = games.length;
  const name = (pid) => g.players?.[pid]?.name || pid;
  const sold = g.teams.flatMap((t) => t.members.filter((m) => !m.random && !m.pre).map((m) => ({ ...m, name: name(m.pid), team: t.name, cap: t.captain })));
  const spent = (t) => t.members.reduce((s, m) => s + (m.price || 0), 0);

  // 1) 우승
  const w = typeof g.winner === 'number' ? g.teams.find((t) => t.i === g.winner) : null;
  if (w) {
    const maxLeft = Math.max(...g.teams.map((t) => t.endGold ?? 0));
    const v = { no, team: w.name, cap: w.captain, spent: spent(w), left: w.endGold ?? 0 };
    if ((w.endGold ?? 0) === 0) add('🏆', T.winAllIn, v, 'win');
    else if ((w.endGold ?? 0) === maxLeft && maxLeft > 0) add('🏆', T.winSaver, v, 'win');
    else add('🏆', T.winPlain, v, 'win');
    const rich = g.teams.slice().sort((a, b) => spent(b) - spent(a))[0];
    if (rich && rich !== w && spent(rich) > spent(w)) add('💸', T.richLost, { team: rich.name, cap: rich.captain, spent: spent(rich) }, 'rich');
  }

  // 1-2) 경기 결과 (입력된 판만)
  const ms = arr(g.matches).filter((m) => m.sa !== m.sb);
  const tOf = (i) => g.teams.find((t) => t.i === i);
  if (ms.length) {
    const fin = ms.filter((m) => m.final).slice(-1)[0];
    const side = (m) => {
      const wi = m.sa > m.sb ? m.a : m.b;
      return { W: tOf(wi), L: tOf(wi === m.a ? m.b : m.a), score: `${Math.max(m.sa, m.sb)}:${Math.min(m.sa, m.sb)}`, sweep: Math.min(m.sa, m.sb) === 0 && Math.max(m.sa, m.sb) >= 2 };
    };
    if (fin) {
      const x = side(fin);
      if (x.W && x.L) add('🏟', x.sweep ? T.finalSweep : T.final, { no, wteam: x.W.name, lteam: x.L.name, wcap: x.W.captain, score: x.score }, 'final');
    }
    // 가장 큰 골드 차이를 뒤집은 경기
    const up = ms
      .map((m) => ({ m, ...side(m) }))
      .filter((x) => x.W && x.L && spent(x.L) - spent(x.W) >= 100)
      .sort((a, b) => spent(b.L) - spent(b.W) - (spent(a.L) - spent(a.W)))[0];
    if (up) add('🔄', T.upset, { wteam: up.W.name, lteam: up.L.name, wgold: spent(up.W), lgold: spent(up.L) }, 'upset');
    // 결승 전 경기 전승 팀 (3경기 이상)
    const pre = ms.filter((m) => !m.final);
    for (const t of g.teams) {
      const mine = pre.filter((m) => m.a === t.i || m.b === t.i);
      const w = mine.filter((m) => (m.sa > m.sb ? m.a : m.b) === t.i).length;
      if (mine.length >= 3 && w === mine.length) {
        add('🛡', T.unbeaten, { team: t.name, cap: t.captain, w }, 'unbeaten');
        break;
      }
    }
  }

  // 2) 최고가 / 신기록
  const top = sold.slice().sort((a, b) => b.price - a.price)[0];
  if (top) {
    const prevMax = Math.max(0, ...games.slice(0, -1).flatMap((x) => x.teams.flatMap((t) => t.members.filter((m) => !m.random && !m.pre).map((m) => m.price))));
    const v = { no, name: top.name, price: top.price, team: top.team, prev: prevMax };
    if (games.length > 1 && top.price > prevMax) add('💰', T.record, v, 'record');
    else if (games.length > 1 && top.price === prevMax) add('💰', T.recordTie, v, 'record');
    else add('💰', T.top, v, 'top');
  }

  // 3) 가성비 / 랜덤
  const cheap = sold.slice().sort((a, b) => a.price - b.price)[0];
  const avg = sold.length ? sold.reduce((s, m) => s + m.price, 0) / sold.length : 0;
  if (cheap && cheap.price <= avg * 0.2) add('🛒', T.bargain, { name: cheap.name, price: cheap.price, team: cheap.team, cap: cheap.cap }, 'bargain');
  const rnd = g.teams.flatMap((t) => t.members.filter((m) => m.random).map((m) => ({ name: name(m.pid), team: t.name })))[0];
  if (rnd) add('🎲', T.random, rnd, 'random');

  // 4) 몸값 변동 (이번 판 vs 그 사람의 직전 본선)
  if (games.length > 1) {
    const prevPrice = (nm) => {
      for (let k = games.length - 2; k >= 0; k--) {
        const x = games[k];
        for (const t of x.teams)
          for (const m of t.members) if (!m.random && !m.pre && (x.players?.[m.pid]?.name || '').trim() === nm.trim()) return m.price;
      }
      return null;
    };
    const moves = sold.map((m) => ({ ...m, a: prevPrice(m.name) })).filter((m) => m.a != null);
    const up = moves.slice().sort((x, y) => y.price - y.a - (x.price - x.a))[0];
    const down = moves.slice().sort((x, y) => x.price - x.a - (y.price - y.a))[0];
    if (up && up.price - up.a >= 40) add('📈', T.rise, { name: up.name, a: up.a, b: up.price, d: up.price - up.a }, 'rise');
    if (down && down.a - down.price >= 40) add('📉', T.drop, { name: down.name, a: down.a, b: down.price, d: down.a - down.price }, 'drop');
    const steady = moves.find((m) => m.a === m.price && m.price >= 100);
    if (steady) add('🪨', T.steady, { name: steady.name, price: steady.price, n: 2 }, 'steady');
  }

  // 5) 입찰 과정 (기록이 있는 판만)
  const snipe = g.lots
    .filter((l) => l.status === 'sold' && l.bids.length)
    .map((l) => ({ l, b: l.bids[l.bids.length - 1] }))
    .filter((x) => x.b.rem <= 1000)
    .sort((a, b) => a.b.rem - b.b.rem)[0];
  if (snipe) {
    const t = g.teams.find((t) => t.i === snipe.b.team);
    add('⏱', T.snipe, { cap: t?.captain || '', name: name(snipe.l.pid), sec: (snipe.b.rem / 1000).toFixed(1) }, 'snipe');
  }
  const war = g.lots.filter((l) => l.status === 'sold').sort((a, b) => b.bids.length - a.bids.length)[0];
  if (war && war.bids.length >= 6) {
    add('⚔️', T.war, { name: name(war.pid), n: war.bids.length, teams: new Set(war.bids.map((b) => b.team)).size, team: g.teams.find((t) => t.i === war.team)?.name || '', price: war.price }, 'war');
  }

  // 6) 연속 기록 (우승 팀이 입력된 판 기준)
  const decided = games.filter((x) => typeof x.winner === 'number');
  if (decided.length >= 2) {
    const winnersBy = decided.map((x) => {
      const wt = x.teams.find((t) => t.i === x.winner);
      return { cap: wt?.captain, players: new Set((wt?.members || []).map((m) => (x.players?.[m.pid]?.name || '').trim())), caps: x.teams.map((t) => t.captain) };
    });
    // 선수 연속 우승
    const lastWin = winnersBy[winnersBy.length - 1];
    let best = null;
    for (const nm of lastWin.players) {
      let k = 0;
      for (let i = winnersBy.length - 1; i >= 0 && winnersBy[i].players.has(nm); i--) k++;
      if (k >= 2 && (!best || k > best.k)) best = { name: nm, k };
    }
    if (best) add('🔥', T.playerStreak, best, 'pstreak');
    // 팀장 연패 (출전한 판만 이어서 셈)
    const caps = new Set(winnersBy.flatMap((x) => x.caps));
    let worst = null;
    for (const c of caps) {
      let k = 0;
      for (let i = winnersBy.length - 1; i >= 0; i--) {
        if (!winnersBy[i].caps.includes(c)) continue;
        if (winnersBy[i].cap === c) break;
        k++;
      }
      if (k >= 2 && (!worst || k > worst.k)) worst = { cap: c, k };
    }
    if (worst) add('🥶', T.capStreakL, worst, 'cstreak');
  }

  // 7) 명장 순위 선두
  const caps = (stats?.captains || []).filter((c) => c.winRate != null);
  if (caps.length) {
    const lead = caps.filter((c) => c.winRate === caps[0].winRate && c.wins === caps[0].wins);
    if (lead.length > 1) add('👑', T.leaderTie, { caps: lead.map((c) => c.name).join(' · ') }, 'leader');
    else add('👑', T.leader, { cap: lead[0].name, rate: `${Math.round(lead[0].winRate * 100)}%` }, 'leader');
  }

  const PRI = ['win', 'final', 'record', 'upset', 'unbeaten', 'pstreak', 'snipe', 'war', 'top', 'rich', 'cstreak', 'drop', 'rise', 'bargain', 'leader', 'random', 'steady'];
  out.sort((a, b) => PRI.indexOf(a.tag) - PRI.indexOf(b.tag));
  return out.slice(0, max).map((h) => ({ ...h, game: no }));
}

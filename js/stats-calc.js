// 본선 결과 보관함(archive) → 통계 계산. 화면/Firebase 와 무관한 순수 함수라 따로 테스트할 수 있다.

const LANES = ['탑', '정글', '미드', '원딜', '서폿'];
const LANE_WORDS = {
  탑: ['탑', 'top'],
  정글: ['정글', 'jg', 'ㅈㄱ'],
  미드: ['미드', 'mid'],
  원딜: ['원딜', 'adc', '바텀'],
  서폿: ['서폿', '서포터', '폿', 'sup'],
};

const arr = (v) => (v == null ? [] : Array.isArray(v) ? v.filter((x) => x != null) : Object.values(v));
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const nameKey = (n) => String(n || '').trim();

/** 메모 "정글 서폿 - 하고싶은말" 에서 희망 라인만 뽑는다. "전라인", "정글빼고다" 같은 표현도 처리 */
export function parseLanes(memo) {
  const lanePart = String(memo || '').split(/\s+-\s+/)[0].toLowerCase();
  if (!lanePart.trim()) return [];
  if (/전\s*라인|올\s*라인|아무거나|상관\s*없/.test(lanePart)) return ['전라인'];
  const hit = LANES.filter((l) => LANE_WORDS[l].some((w) => lanePart.includes(w)));
  if (/빼고|제외|말고|빼면/.test(lanePart)) {
    const rest = LANES.filter((l) => !hit.includes(l));
    return rest.length === LANES.length ? [] : rest;
  }
  return hit;
}

/** archives: Firebase 에서 읽은 archive 객체 그대로 ({id: {...}}) */
/**
 * 1000골드 기준 환산: 그 판 팀들의 시작 골드 "중간값"을 1000으로 보고 모든 금액을 같은 비율로 바꾼다.
 *   예) 시작 골드 480·490·500·510·520 → 중간값 500 → ×2 / 700 평균 대회 → ×1.43 / 1500 → ×0.67
 * 새로 저장되는 기록은 진행자 브라우저가 저장할 때 이미 환산해서 넣는다(goldBase: 1000 표시).
 * goldBase 표시가 없는 예전 기록은 읽을 때 같은 방식으로 환산한다.
 */
export const STD_GOLD = 1000;
const median = (xs) => {
  const v = xs.slice().sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
export function gameScale(g) {
  if (g?.goldBase === STD_GOLD) return 1; // 이미 환산된 기록
  const golds = arr(g?.teams).map((t) => Number(t?.startGold)).filter((x) => x > 0);
  return golds.length ? STD_GOLD / median(golds) : 1;
}
/** 기록 하나를 1000골드 기준으로 바꾼 사본 (원래 시작 골드는 rawStartGold 로 남김) */
export function toStdArchive(a) {
  if (!a || a.goldBase === STD_GOLD) return a;
  const k = gameScale(a);
  const r = (x) => (typeof x === 'number' ? Math.round(x * k) : x ?? null);
  const lots = Array.isArray(a.lots)
    ? a.lots.map((l) => l && { ...l, price: r(l.price), bids: arr(l.bids).map((b) => ({ ...b, amount: r(b.amount) })) })
    : Object.fromEntries(Object.entries(a.lots || {}).map(([lk, l]) => [lk, l && { ...l, price: r(l.price), bids: arr(l.bids).map((b) => ({ ...b, amount: r(b.amount) })) }]));
  return {
    ...a,
    goldBase: STD_GOLD,
    goldScale: Math.round(k * 10000) / 10000,
    teams: arr(a.teams).map((t) => ({ ...t, rawStartGold: t.startGold, startGold: r(t.startGold), endGold: r(t.endGold), members: arr(t.members).map((m) => ({ ...m, price: r(m.price) })) })),
    lots,
  };
}
export function toStdArchives(archives) {
  const out = {};
  for (const [id, a] of Object.entries(archives || {})) out[id] = toStdArchive(a);
  return out;
}

export function computeStats(rawArchives) {
  const archives = toStdArchives(rawArchives);
  const games = Object.entries(archives || {})
    .map(([id, a]) => ({ id, ...a, teams: arr(a.teams).map((t) => ({ ...t, members: arr(t.members) })), lots: arr(a.lots).map((l) => ({ ...l, bids: arr(l.bids) })) }))
    .filter((g) => g.teams.length)
    .sort((a, b) => (a.endedAt || 0) - (b.endedAt || 0));

  const players = new Map(); // 이름 → 집계
  const captains = new Map();
  const pairs = new Map(); // "팀장|선수" → 횟수
  const laneAgg = new Map();
  const posAgg = []; // 1라운드 순서 구간별 낙찰가
  const wars = []; // 매물별 입찰 수
  const snipes = [];
  const gameRows = [];
  const allSold = [];
  let lotsTotal = 0;
  let unsoldR1 = 0;
  let lotsR1 = 0;
  let bidsTotal = 0;
  let snipeCount = 0;
  const moneyMatches = []; // 경기별: 골드를 더 쓴 팀이 이겼나
  let matchTotal = 0;

  const P = (name) => {
    const k = nameKey(name);
    if (!players.has(k)) players.set(k, { name: k, apps: 0, idx: [], prices: [], random: 0, r1Lots: 0, r1Unsold: 0, bids: [], teamsBidding: [], hist: [], wins: 0, decided: 0, mw: 0, ml: 0, lanes: new Set() });
    return players.get(k);
  };
  const C = (name) => {
    const k = nameKey(name);
    if (!captains.has(k)) captains.set(k, { name: k, apps: 0, wins: 0, decided: 0, spent: [], left: [], lotsBid: 0, lotsWonBid: 0, firstBids: 0, bids: 0, top: null, randomGot: 0, teamValue: [], lotsSeen: 0, mw: 0, ml: 0, finals: 0 });
    return captains.get(k);
  };

  games.forEach((g, gi) => {
    const pname = (pid) => g.players?.[pid]?.name || pid;
    const byIndex = new Map(g.teams.map((t) => [t.i, t]));
    const winner = typeof g.winner === 'number' ? g.winner : null;
    const capOf = (ti) => byIndex.get(ti)?.captain || '';

    // 상대 몸값 지수의 기준: 그 판에 풀린 시작 골드 ÷ 참가 인원 (= 1인당 평균 골드 → 지수 100)
    const noslot = new Set(arr(g.noslot));
    const playing = Object.keys(g.players || {}).filter((pid) => !noslot.has(pid));
    const perCap = g.teams.reduce((a, t) => a + (t.startGold || 0), 0) / Math.max(1, playing.length);

    // 참가자 기본 정보 ('자리 없음'으로 빠진 사람은 출전으로 안 셈)
    for (const [pid, p] of Object.entries(g.players || {})) {
      if (noslot.has(pid)) continue;
      const s = P(p.name);
      s.apps++;
      parseLanes(p.memo).forEach((l) => s.lanes.add(l));
    }

    // 팀/팀장
    const teamSpent = g.teams.map((t) => sum(t.members.map((m) => m.price || 0)));
    const maxSpent = Math.max(...teamSpent);
    g.teams.forEach((t, k) => {
      const c = C(t.captain);
      c.apps++;
      c.lotsSeen += g.lots.length;
      c.spent.push(teamSpent[k]);
      c.left.push(t.endGold ?? 0);
      c.teamValue.push(teamSpent[k]);
      if (winner !== null) {
        c.decided++;
        if (t.i === winner) c.wins++;
      }
      for (const m of t.members) {
        const s = P(pname(m.pid));
        const pk = `${nameKey(t.captain)}|${s.name}`;
        pairs.set(pk, (pairs.get(pk) || 0) + 1);
        if (winner !== null) {
          s.decided++;
          if (t.i === winner) s.wins++;
        }
        if (m.random) {
          s.random++;
          c.randomGot++;
          s.hist.push({ g: gi, price: 0, random: true });
        } else if (m.pre) {
          // 사전 배정: 경매로 정해진 값이 아니라서 몸값 통계에서는 뺀다
          s.pre = (s.pre || 0) + 1;
          s.hist.push({ g: gi, price: m.price, random: true });
        } else {
          s.prices.push(m.price);
          if (perCap > 0) s.idx.push((m.price / perCap) * 100);
          s.hist.push({ g: gi, price: m.price });
          allSold.push({ name: s.name, price: m.price, captain: t.captain, team: t.name, game: gi });
          if (!c.top || m.price > c.top.price) c.top = { name: s.name, price: m.price };
          for (const l of parseLanes(g.players?.[m.pid]?.memo)) {
            if (!laneAgg.has(l)) laneAgg.set(l, []);
            laneAgg.get(l).push(m.price);
          }
        }
      }
    });

    // 경기 결과 (부전승은 애초에 입력하지 않음)
    const matches = arr(g.matches).filter((m) => byIndex.has(m.a) && byIndex.has(m.b) && m.sa !== m.sb);
    const spentOf = (ti) => teamSpent[g.teams.indexOf(byIndex.get(ti))];
    for (const m of matches) {
      matchTotal++;
      const w = m.sa > m.sb ? m.a : m.b;
      const l = w === m.a ? m.b : m.a;
      const cw = C(capOf(w));
      const cl = C(capOf(l));
      cw.mw++;
      cl.ml++;
      if (m.final) (cw.finals++, cl.finals++);
      byIndex.get(w).members.forEach((x) => P(pname(x.pid)).mw++);
      byIndex.get(l).members.forEach((x) => P(pname(x.pid)).ml++);
      const sw = spentOf(w), sl = spentOf(l);
      if (sw !== sl) moneyMatches.push({ richWon: sw > sl, diff: Math.abs(sw - sl), final: !!m.final });
    }

    // 매물(입찰 과정)
    let gameBids = 0;
    let gameDur = 0;
    for (const lot of g.lots) {
      lotsTotal++;
      const s = P(pname(lot.pid));
      const bids = lot.bids;
      gameBids += bids.length;
      bidsTotal += bids.length;
      gameDur += lot.dur || 0;
      s.bids.push(bids.length);
      const teamsIn = new Set(bids.map((b) => b.team));
      s.teamsBidding.push(teamsIn.size);
      if (lot.round === 1) {
        lotsR1++;
        s.r1Lots++;
        if (lot.status === 'unsold') {
          unsoldR1++;
          s.r1Unsold++;
        } else if (lot.of) {
          const pos = lot.idx / Math.max(1, lot.of - 1); // 0(처음) ~ 1(마지막)
          posAgg.push({ pos, idx: lot.idx, price: lot.price });
        }
      }
      // 팀장별 입찰 성향
      teamsIn.forEach((ti) => {
        const c = C(capOf(ti));
        c.lotsBid++;
        if (lot.status === 'sold' && lot.team === ti) c.lotsWonBid++;
      });
      bids.forEach((b) => (C(capOf(b.team)).bids += 1));
      if (bids[0]) C(capOf(bids[0].team)).firstBids++;
      if (bids.length) wars.push({ name: s.name, bids: bids.length, teams: teamsIn.size, price: lot.price || 0, status: lot.status, team: byIndex.get(lot.team)?.name || '', game: gi });
      bids.forEach((b, bi) => {
        if (b.rem <= 1000) {
          snipeCount++;
          const decisive = bi === bids.length - 1 && lot.status === 'sold';
          if (decisive) snipes.push({ name: s.name, captain: capOf(b.team), amount: b.amount, rem: b.rem, game: gi });
        }
      });
    }

    const soldPrices = g.teams.flatMap((t) => t.members.filter((m) => !m.random && !m.pre).map((m) => m.price));
    const top = g.teams
      .flatMap((t) => t.members.filter((m) => !m.random && !m.pre).map((m) => ({ name: pname(m.pid), price: m.price, team: t.name })))
      .sort((a, b) => b.price - a.price)[0];
    const wTeam = winner !== null ? byIndex.get(winner) : null;
    gameRows.push({
      no: gi + 1,
      id: g.id,
      roomId: g.roomId,
      hostUid: g.hostUid,
      endedAt: g.endedAt,
      scale: g.goldScale || 1, // 1000골드 기준 환산 배율
      manual: !!g.manual, // 사진으로 옮겨 넣은 판 (입찰 과정·순서 정보 없음)
      teams: g.teams.map((t, k) => ({ i: t.i, name: t.name, captain: t.captain, spent: teamSpent[k] })),
      total: sum(soldPrices),
      avg: avg(soldPrices),
      top,
      unsold: g.lots.filter((l) => l.round === 1 && l.status === 'unsold').length,
      random: g.teams.reduce((a, t) => a + t.members.filter((m) => m.random).length, 0),
      bids: gameBids,
      dur: gameDur,
      winner,
      matches: matches.length,
      winnerName: wTeam ? `${wTeam.name} (${wTeam.captain})` : null,
      richestWon: wTeam ? teamSpent[g.teams.indexOf(wTeam)] === maxSpent : null,
    });
  });

  // ---------- 정리 ----------
  const playerRows = [...players.values()]
    .map((s) => ({
      name: s.name,
      apps: s.apps,
      sold: s.prices.length,
      avg: avg(s.prices),
      idxAvg: avg(s.idx), // 상대 몸값 지수 평균 (100 = 그 판 1인당 평균 골드)
      idxN: s.idx.length,
      max: s.prices.length ? Math.max(...s.prices) : null,
      min: s.prices.length ? Math.min(...s.prices) : null,
      random: s.random,
      r1UnsoldRate: s.r1Lots ? s.r1Unsold / s.r1Lots : null,
      avgBids: avg(s.bids),
      avgTeams: avg(s.teamsBidding),
      winRate: s.decided ? s.wins / s.decided : null,
      wins: s.wins,
      decided: s.decided,
      mw: s.mw,
      ml: s.ml,
      matchRate: s.mw + s.ml ? s.mw / (s.mw + s.ml) : null, // 경기(세트 묶음) 승률
      lanes: [...s.lanes],
      hist: s.hist,
      trend: s.prices.length >= 2 ? s.hist.filter((h) => !h.random).slice(-1)[0].price - s.hist.filter((h) => !h.random).slice(-2)[0].price : null,
    }))
    .sort((a, b) => (b.avg ?? -1) - (a.avg ?? -1));

  const captainRows = [...captains.values()]
    .map((c) => ({
      name: c.name,
      apps: c.apps,
      avgSpent: avg(c.spent),
      avgLeft: avg(c.left),
      bidsPerLot: c.lotsBid ? c.bids / c.lotsBid : null,
      firstBidRate: c.lotsSeen ? c.firstBids / c.lotsSeen : null,
      firstBids: c.firstBids,
      bidWinRate: c.lotsBid ? c.lotsWonBid / c.lotsBid : null,
      top: c.top,
      randomGot: c.randomGot,
      winRate: c.decided ? c.wins / c.decided : null,
      wins: c.wins,
      decided: c.decided,
      mw: c.mw,
      ml: c.ml,
      finals: c.finals,
      matchRate: c.mw + c.ml ? c.mw / (c.mw + c.ml) : null,
    }))
    // 명장 순위: 우승률 → 우승 횟수 → 경기 승률 → 출전 횟수 → 입찰 성공률
    .sort(
      (a, b) =>
        (b.winRate ?? -1) - (a.winRate ?? -1) ||
        b.wins - a.wins ||
        (b.matchRate ?? -1) - (a.matchRate ?? -1) ||
        b.apps - a.apps ||
        (b.bidWinRate ?? -1) - (a.bidWinRate ?? -1)
    );

  const pairRows = [...pairs.entries()]
    .map(([k, n]) => ({ captain: k.split('|')[0], player: k.split('|')[1], n }))
    .filter((p) => p.n >= 2)
    .sort((a, b) => b.n - a.n)
    .slice(0, 10);

  const laneRows = [...laneAgg.entries()]
    .map(([lane, ps]) => ({ lane, n: ps.length, avg: avg(ps), max: Math.max(...ps) }))
    .sort((a, b) => b.avg - a.avg);

  const thirds = [
    { label: '초반', from: 0, to: 1 / 3 },
    { label: '중반', from: 1 / 3, to: 2 / 3 },
    { label: '후반', from: 2 / 3, to: 1.0001 },
  ].map((b) => {
    const ps = posAgg.filter((p) => p.pos >= b.from && p.pos < b.to).map((p) => p.price);
    return { label: b.label, n: ps.length, avg: avg(ps) };
  });
  const byIdx = [];
  posAgg.forEach((p) => {
    (byIdx[p.idx] ||= []).push(p.price);
  });
  const positionRows = byIdx.map((ps, i) => ({ pos: i + 1, n: ps ? ps.length : 0, avg: ps ? avg(ps) : null }));

  const decidedGames = gameRows.filter((g) => g.winner !== null);
  const winnerSpent = decidedGames.map((g) => g.teams.find((t) => t.i === g.winner)?.spent ?? 0);
  const loserSpent = decidedGames.flatMap((g) => g.teams.filter((t) => t.i !== g.winner).map((t) => t.spent));

  const soldPricesAll = allSold.map((s) => s.price);
  return {
    games: gameRows,
    overview: {
      games: games.length,
      decided: decidedGames.length,
      totalGold: sum(soldPricesAll),
      avgPrice: avg(soldPricesAll),
      record: allSold.slice().sort((a, b) => b.price - a.price)[0] || null,
      r1UnsoldRate: lotsR1 ? unsoldR1 / lotsR1 : null,
      bidsPerLot: lotsTotal ? bidsTotal / lotsTotal : null,
      snipeCount,
      players: players.size,
    },
    topPrices: allSold.slice().sort((a, b) => b.price - a.price).slice(0, 10),
    players: playerRows,
    captains: captainRows,
    pairs: pairRows,
    lanes: laneRows,
    order: { thirds, positions: positionRows },
    wars: wars.sort((a, b) => b.bids - a.bids || b.price - a.price).slice(0, 5),
    snipes: snipes.sort((a, b) => a.rem - b.rem).slice(0, 5),
    money: {
      decided: decidedGames.length,
      richestWonRate: decidedGames.length ? decidedGames.filter((g) => g.richestWon).length / decidedGames.length : null,
      winnerAvgSpent: avg(winnerSpent),
      loserAvgSpent: avg(loserSpent),
      // 경기 단위: 골드를 더 쓴 팀이 이긴 비율 + 반반(50%)이라고 가정했을 때 이 정도로 쏠릴 확률(양측 이항검정)
      matches: matchTotal,
      matchN: moneyMatches.length,
      richMatchWins: moneyMatches.filter((m) => m.richWon).length,
      richMatchRate: moneyMatches.length ? moneyMatches.filter((m) => m.richWon).length / moneyMatches.length : null,
      richMatchP: moneyMatches.length ? binomTwoSided(moneyMatches.filter((m) => m.richWon).length, moneyMatches.length) : null,
    },
  };
}

/** 양측 이항검정 p값 (p=0.5): 동전 던지기라면 이만큼(혹은 더) 한쪽으로 쏠릴 확률 */
export function binomTwoSided(k, n) {
  if (!n) return null;
  const pmf = [];
  let c = 1;
  for (let i = 0; i <= n; i++) {
    pmf.push(c / 2 ** n);
    c = (c * (n - i)) / (i + 1);
  }
  const obs = pmf[k];
  return Math.min(1, pmf.filter((p) => p <= obs * (1 + 1e-9)).reduce((a, b) => a + b, 0));
}

/**
 * 추천 시작 골드: 팀장도 팀원 한 명으로 보고, 팀장 몸값이 비쌀수록 골드를 덜 준다.
 * - 팀장 몸값 = 상대 몸값 지수(기록이 적을수록 100 쪽으로 당김) × 1인당 평균 골드
 * - 네 팀(참가 팀) 평균과의 차이의 절반만큼 더하거나 뺀다 (절반 보정)
 * captains: [{ i, name }], playerRows: computeStats().players, playerCount: 경매 참가 인원
 */
export function recommendGold(captains, playerRows, playerCount, { base = 1000, step = 10, strength = 0.5 } = {}) {
  if (!captains.length) return [];
  const byName = new Map((playerRows || []).map((p) => [p.name, p]));
  const perCap = (base * captains.length) / Math.max(1, playerCount || captains.length * 4);
  const rows = captains.map((c) => {
    const h = byName.get(String(c.name || '').trim());
    const n = h?.idxN || 0;
    const raw = n ? h.idxAvg : null;
    const shrunk = n ? (n * raw + 100) / (n + 1) : 100; // 기록 n번 + 평균(100) 1번 가중
    return { ...c, n, raw, shrunk, value: (shrunk / 100) * perCap };
  });
  const mean = rows.reduce((a, r) => a + r.value, 0) / rows.length;
  let out = rows.map((r) => ({ ...r, gold: Math.max(0, Math.round((base + strength * (mean - r.value)) / step) * step) }));
  // 반올림으로 합계가 어긋나면 가장 많이 받는 팀에서 맞춘다
  const diff = base * rows.length - out.reduce((a, r) => a + r.gold, 0);
  if (diff) {
    const k = out.reduce((bi, r, i) => (r.gold > out[bi].gold ? i : bi), 0);
    out[k] = { ...out[k], gold: out[k].gold + diff };
  }
  return out;
}

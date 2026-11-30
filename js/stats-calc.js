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
export function computeStats(archives) {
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

  const P = (name) => {
    const k = nameKey(name);
    if (!players.has(k)) players.set(k, { name: k, apps: 0, prices: [], random: 0, r1Lots: 0, r1Unsold: 0, bids: [], teamsBidding: [], hist: [], wins: 0, decided: 0, lanes: new Set() });
    return players.get(k);
  };
  const C = (name) => {
    const k = nameKey(name);
    if (!captains.has(k)) captains.set(k, { name: k, apps: 0, wins: 0, decided: 0, spent: [], left: [], lotsBid: 0, lotsWonBid: 0, firstBids: 0, bids: 0, top: null, randomGot: 0, teamValue: [], lotsSeen: 0 });
    return captains.get(k);
  };

  games.forEach((g, gi) => {
    const pname = (pid) => g.players?.[pid]?.name || pid;
    const byIndex = new Map(g.teams.map((t) => [t.i, t]));
    const winner = typeof g.winner === 'number' ? g.winner : null;
    const capOf = (ti) => byIndex.get(ti)?.captain || '';

    // 참가자 기본 정보
    for (const [pid, p] of Object.entries(g.players || {})) {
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
      max: s.prices.length ? Math.max(...s.prices) : null,
      min: s.prices.length ? Math.min(...s.prices) : null,
      random: s.random,
      r1UnsoldRate: s.r1Lots ? s.r1Unsold / s.r1Lots : null,
      avgBids: avg(s.bids),
      avgTeams: avg(s.teamsBidding),
      winRate: s.decided ? s.wins / s.decided : null,
      wins: s.wins,
      decided: s.decided,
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
    }))
    // 명장 순위: 승률 → 우승 횟수 → 출전 횟수 → 입찰 성공률
    .sort((a, b) => (b.winRate ?? -1) - (a.winRate ?? -1) || b.wins - a.wins || b.apps - a.apps || (b.bidWinRate ?? -1) - (a.bidWinRate ?? -1));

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
    },
  };
}

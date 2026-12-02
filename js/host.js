// 진행자 = 심판. 공식 경매 상태(state)는 오직 이 브라우저만 쓴다.
// 팀장은 bidRequests 에 {team, amount, ts} 만 쓰고, 여기서 검사한 뒤 state 를 갱신한다.
import * as fb from './firebase.js';
import {
  TEAM_COUNT,
  PLAYER_COUNT,
  MEMBERS_PER_TEAM,
  START_GOLD,
  BID_STEP,
  FIRST_MS,
  BID_MS,
  GRACE_MS,
  INTERLUDE_MS,
  MIN_RESUME_MS,
  TEAM_COLORS,
  DEFAULT_TEAM_NAMES,
  normalizeState,
  clone,
  memberCount,
  slotsLeft,
  teamCap,
  activeTeamIdx,
  totalSlotsLeft,
  teamName,
  playerName,
  unsoldOf,
  esc,
  randomId,
  randomToken,
  eventId,
  toast,
} from './model.js';
import { generateSeed, sha256Hex, shuffleWithSeed, assignWithSeed } from './shuffle.js';
import { computeStats, recommendGold, toStdArchive } from './stats-calc.js';

const MY_ROOMS_KEY = 'auction-my-rooms';

export function rememberRoom(roomId) {
  try {
    const list = JSON.parse(localStorage.getItem(MY_ROOMS_KEY) || '[]').filter((r) => r.id !== roomId);
    list.unshift({ id: roomId, at: Date.now() });
    localStorage.setItem(MY_ROOMS_KEY, JSON.stringify(list.slice(0, 10)));
  } catch {}
}
export function myRooms() {
  try {
    return JSON.parse(localStorage.getItem(MY_ROOMS_KEY) || '[]');
  } catch {
    return [];
  }
}

/**
 * 새 방 생성: meta(진행자 UID)와 방 만들기 비밀번호(createProof)를 함께 쓰고, 그다음 비밀 토큰과 초기 상태를 쓴다.
 * 비밀번호는 Firebase 콘솔의 config/createPassword 와 보안 규칙에서 비교한다 (사이트 코드에는 들어 있지 않음).
 */
export async function createRoom({ db, uid }, password, official = false) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const roomId = randomId(6);
    try {
      await fb.update(fb.ref(db), {
        [`rooms/${roomId}/meta`]: { hostUid: uid, createdAt: fb.serverTimestamp() },
        [`rooms/${roomId}/createProof`]: String(password || ''),
        [`roomIndex/${roomId}`]: fb.serverTimestamp(),
      });
    } catch (e) {
      // 비밀번호가 틀렸거나(대부분) 드물게 방 ID 가 겹친 경우
      if (attempt === 2 || /permission/i.test(e.code || e.message)) {
        const err = new Error('비밀번호가 틀렸습니다');
        err.code = 'bad-password';
        throw err;
      }
      continue;
    }
    const tokens = {};
    for (let i = 0; i < TEAM_COUNT; i++) tokens[i] = randomToken(12);
    await fb.update(fb.ref(db, `rooms/${roomId}`), {
      'secrets/tokens': tokens,
      state: { phase: 'setup', round: 1, official: !!official, game: 1 },
    });
    rememberRoom(roomId);
    await cleanupOldRooms(db, roomId).catch((e) => console.warn('오래된 방 정리 실패', e));
    return roomId;
  }
  throw new Error('방 생성 실패');
}

/** 하루(ROOM_TTL_MS) 지난 방은 방 데이터를 지운다. 본선 결과는 archive 에 따로 남아 있어서 통계에는 영향 없음 */
const ROOM_TTL_MS = 24 * 60 * 60 * 1000;
async function cleanupOldRooms(db, keepId) {
  const idx = (await fb.get(fb.ref(db, 'roomIndex'))).val() || {};
  const cutoff = fb.serverNow() - ROOM_TTL_MS - 60 * 1000; // 시계 오차 여유 1분
  const old = Object.entries(idx).filter(([id, at]) => id !== keepId && typeof at === 'number' && at < cutoff);
  for (const [id] of old) {
    // 한 방씩 따로 지운다 (하나가 실패해도 나머지는 계속)
    await fb
      .update(fb.ref(db), { [`rooms/${id}`]: null, [`roomIndex/${id}`]: null })
      .catch(() => fb.remove(fb.ref(db, `roomIndex/${id}`))) // 방이 이미 없으면 색인만 지움
      .catch((e) => console.warn('삭제 실패', id, e));
  }
  return old.length;
}

/** 본선 결과 보관함에 넣을 요약 (통계 계산용, 방이 지워져도 남음) */
export function buildArchive(S, roomId) {
  const teams = [];
  S.teams.forEach((t, i) => {
    if (t.active === false) return;
    const members = Object.entries(t.members || {})
      .map(([pid, m]) => ({ pid, price: m.price || 0, round: m.round || 0, random: !!m.random, pre: !!m.pre, seq: m.seq || 0 }))
      .sort((a, b) => a.seq - b.seq);
    const spent = members.reduce((a, m) => a + m.price, 0);
    teams.push({ i, name: t.name, captain: t.captain, startGold: typeof t.startGold === 'number' ? t.startGold : t.gold + spent, endGold: t.gold, members });
  });
  const players = {};
  for (const [pid, p] of Object.entries(S.players || {})) players[pid] = { name: p.name, memo: p.memo || '' };
  const lots = Object.values(S.lots || {}).map((l) => ({ ...l, bids: (l.bids && (Array.isArray(l.bids) ? l.bids : Object.values(l.bids))) || [] }));
  const noslot = Object.keys(players).filter((pid) => ['r1', 'r2', 'r3'].some((r) => S.results?.[r]?.[pid]?.status === 'noslot'));
  const matches = Object.values(S.matches || {})
    .filter((m) => typeof m.a === 'number' && typeof m.b === 'number')
    .sort((a, b) => (a.at || 0) - (b.at || 0))
    .map((m) => ({ a: m.a, b: m.b, sa: m.sa, sb: m.sb, final: !!m.final }));
  // 경매는 입력한 골드 그대로 진행하고, 통계용 기록은 시작 골드 중간값 = 1000 기준으로 환산해서 저장
  return toStdArchive({ v: 1, roomId, game: S.game || 1, teams, players, order1: S.orders.r1 || [], order2: S.orders.r2 || [], lots, noslot, matches });
}

export async function initHost(ctx, slot) {
  const { db, uid, roomId } = ctx;
  const R = (p = '') => fb.ref(db, `rooms/${roomId}${p ? '/' + p : ''}`);

  if (ctx.meta.hostUid !== uid) {
    slot.innerHTML = `<section class="card error-card">
      <h2>이 브라우저는 진행자가 아닙니다</h2>
      <p>진행자 화면은 방을 만든 브라우저에서만 열 수 있습니다. (익명 로그인 정보가 브라우저에 저장되어 있어야 함)</p>
      <p><a class="btn" href="?room=${esc(roomId)}&role=viewer">관전자로 보기</a></p></section>`;
    return;
  }
  rememberRoom(roomId);

  // ---------- 초기 로드 ----------
  let S = normalizeState((await fb.get(R('state'))).val());
  const tokens = (await fb.get(R('secrets/tokens'))).val() || {};
  // 예전(4팀) 방에는 5·6번 팀장 토큰이 없어서 채워 넣는다
  for (let i = 0; i < TEAM_COUNT; i++) {
    if (!tokens[i]) {
      tokens[i] = randomToken(12);
      fb.set(R('secrets/tokens/' + i), tokens[i]).catch(() => {});
    }
  }
  let active = true; // 이 탭이 현재 심판인지 (다른 탭이 열리면 false)
  let connected = fb.isConnected();
  let busy = false; // 비동기 작업 중에는 타이머/입찰 처리를 멈춤
  let lastHistory = null;
  // 추천 시작 골드 계산용 역대 본선 기록
  let histPlayers = [];
  let refreshRec = () => {};
  fb.onValue(
    fb.ref(db, 'archive'),
    (snap) => {
      histPlayers = computeStats(snap.val() || {}).players;
      refreshRec();
    },
    () => {}
  );
  const queue = [];
  const sessionId = randomToken(6);

  function commit(logs = [], extra = {}) {
    const upd = { state: clone(S), ...extra };
    for (const [text, type] of logs) {
      const k = fb.push(R('log')).key;
      upd['log/' + k] = { t: fb.serverTimestamp(), text, type: type || 'info' };
    }
    return fb.update(R(), upd).catch((e) => {
      console.error(e);
      toast('저장 실패: ' + e.message, 'error');
    });
  }

  /** 되돌리기용 스냅샷. 진행 중이면 '일시정지 + 남은 시간' 형태로 저장 */
  function snapshotOf(src, now = fb.serverNow()) {
    const s = clone(src);
    delete s.lastEvent;
    if (s.phase === 'bidding') {
      s.paused = true;
      if (s.current && s.current.deadline) {
        s.current.remainingMs = Math.max(MIN_RESUME_MS, s.current.deadline - now);
        s.current.deadline = null;
      }
    }
    return s;
  }
  function historyEntry(label, snap) {
    const k = fb.push(R('history')).key;
    return { ['history/' + k]: { label, at: fb.serverTimestamp(), state: snap } };
  }

  // 진행자 재접속(새로고침) → 자동 일시정지
  if (S.phase === 'bidding' && !S.paused) {
    const now = fb.serverNow();
    S.paused = true;
    if (S.current && S.current.deadline) {
      S.current.remainingMs = Math.max(5000, S.current.deadline - now);
      S.current.deadline = null;
    }
    await commit([['진행자 재접속 — 자동 일시정지', 'admin']]);
  }
  // 진행자가 없는 동안 쌓인 입찰 요청은 무효
  await fb.set(R('bidRequests'), null);

  // 탭 잠금: 가장 마지막에 연 탭만 심판
  await fb.update(R('meta'), { hostSession: sessionId });
  fb.onValue(R('meta/hostSession'), (s) => {
    const v = s.val();
    if (v && v !== sessionId && active) {
      active = false;
      showInactive();
    }
  });

  // 접속 상태 + 끊겼다가 다시 연결되면 자동 일시정지
  let everConnected = false;
  let lost = false;
  fb.onConnectionChange(async (c) => {
    connected = c;
    if (c) {
      const pref = R('presence/host');
      try {
        await fb.onDisconnect(pref).remove();
        await fb.set(pref, true);
      } catch (e) {
        console.error(e);
      }
      if (everConnected && lost && active && S.phase === 'bidding' && !S.paused) {
        pause('진행자 연결 복구 — 자동 일시정지');
      }
      everConnected = true;
      lost = false;
      drain();
    } else if (everConnected) lost = true;
  });

  // ---------- 입찰 처리 ----------
  function validateBid(req) {
    const team = Number(req.team);
    const amount = req.amount;
    if (S.phase !== 'bidding' || !S.current) return '지금은 입찰 시간이 아닙니다';
    if (S.paused) return '일시정지 중입니다';
    if (!(team >= 0 && team < TEAM_COUNT)) return '잘못된 팀';
    if (S.teams[team].active === false) return '이번 경매에 참여하지 않는 팀입니다';
    if (typeof req.ts !== 'number' || req.ts < (S.current.startedAt || 0)) return '이전 매물에 대한 입찰입니다';
    if (!S.current.deadline || req.ts > S.current.deadline) return '시간이 초과되었습니다';
    if (!Number.isInteger(amount) || amount < BID_STEP) return `최소 ${BID_STEP}골드 이상`;
    if (amount % BID_STEP !== 0) return `${BID_STEP}골드 단위로만 입찰할 수 있습니다`;
    const high = S.current.high?.amount || 0;
    if (amount <= high) return `현재 최고가(${high})보다 높아야 합니다`;
    const t = S.teams[team];
    if (slotsLeft(t) <= 0) return '팀원이 이미 꽉 찼습니다';
    if (amount > t.gold) return `골드가 부족합니다 (보유 ${t.gold})`;
    return null;
  }

  function processBid(snap) {
    const req = snap.val() || {};
    const team = Number(req.team);
    const reason = validateBid(req);
    const extra = { ['bidRequests/' + snap.key]: null };
    if (team >= 0 && team < TEAM_COUNT) {
      extra['bidResults/' + team] = { reqId: snap.key, ok: !reason, reason: reason || null, amount: req.amount ?? null };
    }
    if (reason) {
      fb.update(R(), extra).catch((e) => console.error(e));
      return;
    }
    const now = fb.serverNow();
    // 통계용 입찰 기록: 매물 시작 후 몇 ms 에, 마감까지 몇 ms 남기고 불렀는지
    const bids = S.current.bids || [];
    bids.push({ team, amount: req.amount, t: Math.max(0, req.ts - (S.current.startedAt || req.ts)), rem: Math.max(0, (S.current.deadline || req.ts) - req.ts) });
    S.current.bids = bids;
    S.current.high = { team, amount: req.amount };
    S.current.deadline = now + BID_MS;
    S.current.duration = BID_MS;
    commit([[`${teamName(S, team)} ${req.amount}골드 입찰 (${playerName(S, S.current.pid)})`, 'bid']], extra);
  }

  function drain() {
    while (queue.length && !busy && active && connected) processBid(queue.shift());
  }
  fb.onChildAdded(R('bidRequests'), (snap) => {
    if (!active) return;
    queue.push(snap);
    drain();
  });

  // ---------- 매물 진행 ----------
  /** 남은 사람들을 '자리 없음'으로 처리 (모든 팀 정원 완료). 로그 문구 반환 */
  function markNoSlot(key, pids) {
    for (const pid of pids) S.results[key][pid] = { status: 'noslot' };
    return pids.length ? `자리 없음 ${pids.length}명 (모든 팀 정원 완료): ${pids.map((p) => playerName(S, p)).join(', ')}` : '';
  }
  function startNextLot(now) {
    const key = 'r' + S.round;
    const order = S.orders[key];
    const i = S.cursor + 1;
    const full = totalSlotsLeft(S) <= 0;
    if (i >= order.length || full) {
      const logs = [];
      if (full) {
        // 모든 팀이 꽉 찼으면 아직 안 나온 사람과 이번 라운드 유찰자는 들어갈 자리가 없다
        const rest = order.slice(Math.max(0, i)).filter((pid) => !S.results[key][pid]);
        const msg = markNoSlot(key, [...rest, ...unsoldOf(S, S.round)]);
        if (msg) logs.push([msg, 'info']);
      }
      S.phase = 'roundEnd';
      S.current = null;
      S.cursor = order.length - 1;
      const n = unsoldOf(S, S.round).length;
      logs.unshift([`${S.round}라운드 종료 — 유찰 ${n}명${full ? ' · 모든 팀 정원 완료' : ''}`, 'info']);
      commit(logs);
      return;
    }
    S.cursor = i;
    const pid = order[i];
    S.current = { pid, idx: i, high: null, bids: [], deadline: now + FIRST_MS, duration: FIRST_MS, startedAt: now };
    commit([[`${S.round}R ${i + 1}번 ${playerName(S, pid)} 경매 시작`, 'info']]);
  }

  function resolveLot(now) {
    const cur = S.current;
    const pid = cur.pid;
    const r = S.round;
    const key = 'r' + r;
    const name = playerName(S, pid);
    // 되돌리면 이 선수를 처음부터 다시 경매 (일시정지 상태)
    const snap = snapshotOf(S, now);
    snap.current = { pid, idx: cur.idx, high: null, deadline: null, remainingMs: FIRST_MS, duration: FIRST_MS, startedAt: cur.startedAt };
    let label;
    const lot = { pid, round: r, idx: cur.idx, of: (S.orders[key] || []).length, bids: cur.bids || [], dur: Math.max(0, now - (cur.startedAt || now)) };
    if (cur.high) Object.assign(lot, { status: 'sold', team: cur.high.team, price: cur.high.amount });
    else lot.status = 'unsold';
    S.lots[`${key}_${pid}`] = lot;
    if (cur.high) {
      const { team, amount } = cur.high;
      const t = S.teams[team];
      t.gold -= amount;
      t.members[pid] = { price: amount, seq: ++S.seq, round: r };
      S.results[key][pid] = { status: 'sold', team, price: amount };
      label = `${r}R ${cur.idx + 1}번 ${name} → ${teamName(S, team)} ${amount}골드 낙찰`;
      S.lastEvent = { id: eventId(), type: 'sold', pid, team, amount };
      commitAfterResolve(label, 'sold', snap, now);
    } else {
      S.results[key][pid] = { status: 'unsold' };
      label = `${r}R ${cur.idx + 1}번 ${name} 유찰`;
      S.lastEvent = { id: eventId(), type: 'unsold', pid };
      commitAfterResolve(label, 'unsold', snap, now);
    }
  }
  function commitAfterResolve(label, type, snap, now) {
    S.current = null;
    S.nextAt = now + INTERLUDE_MS;
    commit([[label, type]], historyEntry(label, snap));
  }

  function tick() {
    if (!active || !connected || busy) return;
    if (S.phase !== 'bidding' || S.paused) return;
    const now = fb.serverNow();
    if (S.current) {
      if (S.current.deadline && now >= S.current.deadline + GRACE_MS) resolveLot(now);
    } else if (now >= (S.nextAt || 0)) {
      startNextLot(now);
    }
  }
  setInterval(tick, 100);

  // ---------- 진행자 액션 ----------
  function pause(logText = '일시정지') {
    if (S.phase !== 'bidding' || S.paused) return;
    const now = fb.serverNow();
    S.paused = true;
    if (S.current && S.current.deadline) {
      S.current.remainingMs = Math.max(0, S.current.deadline - now);
      S.current.deadline = null;
    }
    commit([[logText, 'admin']]);
  }
  function resume() {
    if (S.phase !== 'bidding' || !S.paused) return;
    const now = fb.serverNow();
    S.paused = false;
    if (S.current) {
      S.current.deadline = now + Math.max(S.current.remainingMs ?? FIRST_MS, MIN_RESUME_MS);
      S.current.remainingMs = null;
    } else {
      S.nextAt = now + INTERLUDE_MS;
    }
    commit([['재개', 'admin']]);
  }

  async function withBusy(fn) {
    if (busy) return;
    busy = true;
    try {
      await fn();
    } catch (e) {
      console.error(e);
      toast('오류: ' + e.message, 'error');
    } finally {
      busy = false;
      renderControls(true);
      drain();
    }
  }

  /** 사전 배정(경매 없이 미리 팀에 넣은 사람)을 팀에 반영한다. 반환: 경매에 나갈 pid 목록 */
  function applyPre(teamsArr, players, pre) {
    let seq = 0;
    const logs = [];
    for (const pid of Object.keys(players).sort()) {
      const a = pre?.[pid];
      if (!a) continue;
      const t = teamsArr[a.team];
      t.members[pid] = { price: a.price, seq: ++seq, round: 0, pre: true };
      t.gold -= a.price;
      logs.push(`${players[pid].name} → ${t.name} (${a.price}골드)`);
    }
    const auctionPids = Object.keys(players).sort().filter((pid) => !pre?.[pid]);
    return { auctionPids, seq, logs };
  }

  async function confirmRoster(teams, players, pre = {}) {
    await withBusy(async () => {
      const seed = generateSeed();
      const hash = await sha256Hex(seed);
      const teamsArr = teams.map((t) => ({ name: t.name, captain: t.captain, gold: t.gold ?? START_GOLD, startGold: t.gold ?? START_GOLD, members: {}, active: t.active, cap: t.cap }));
      const { auctionPids: pids, seq, logs: preLogs } = applyPre(teamsArr, players, pre);
      const order = shuffleWithSeed(pids, seed);
      S = normalizeState({
        phase: 'ready',
        round: 1,
        paused: false,
        teams: teamsArr,
        pre,
        players,
        orders: { r1: order },
        results: {},
        shuffle: { r1: { hash, input: pids } },
        cursor: -1,
        current: null,
        seq,
        official: S.official,
        game: S.game || 1,
        lots: {},
        winner: null,
      });
      const act = teams.filter((t) => t.active);
      const goldLine = act.map((t) => `${t.name} ${t.gold ?? START_GOLD}`).join(' · ');
      await commit([
        [`참가: 팀 ${act.length}개 · 팀원 ${Object.keys(players).length}명 (경매 ${pids.length}명) · 팀당 정원 ${act[0]?.cap ?? 0}명`, 'admin'],
        [`시작 골드: ${goldLine}`, 'admin'],
        ...(preLogs.length ? [[`사전 배정: ${preLogs.join(' · ')}`, 'admin']] : []),
        [`명단 확정 · 1라운드 셔플 시드 해시 공개: ${hash.slice(0, 16)}…`, 'admin'],
      ], {
        'secrets/seeds': { r1: seed },
        history: null,
      });
    });
  }

  /**
   * 같은 명단으로 다시 경매: 팀장·팀 이름·시작 골드·정원·팀원 명단은 그대로 두고
   * 낙찰/유찰 결과를 모두 지운 뒤 새 시드로 1라운드 셔플을 다시 한다.
   * 이전 판 시드는 로그에 공개해서 조작이 없었음을 확인할 수 있게 한다.
   */
  async function restartAuction() {
    const msg =
      '같은 명단으로 경매를 처음부터 다시 할까요?\n\n' +
      '· 유지: 팀장, 팀 이름, 시작 골드, 팀원 명단\n' +
      '· 초기화: 낙찰·유찰 결과, 남은 골드, 2라운드/랜덤 배분\n' +
      '· 1라운드 순서는 새 시드로 다시 셔플됩니다\n\n' +
      '되돌리기 기록도 지워져서 이 작업은 취소할 수 없습니다.';
    if (!confirm(msg)) return;
    await withBusy(async () => {
      const oldSeeds = (await fb.get(R('secrets/seeds'))).val() || {};
      const seedLine = ['r1', 'r2', 'r3']
        .filter((k) => oldSeeds[k])
        .map((k) => `${k === 'r3' ? '랜덤배분' : k.slice(1) + 'R'} ${oldSeeds[k]}`)
        .join(' · ');
      const players = {};
      for (const [pid, p] of Object.entries(S.players || {})) players[pid] = { name: p.name, memo: p.memo || '' };
      if (!Object.keys(players).length) throw new Error('팀원 명단이 비어 있습니다');
      const teams = S.teams.map((t) => {
        // 예전 방(시작 골드 기록 없음)은 남은 골드 + 낙찰가 합계로 복원
        const spent = Object.values(t.members || {}).reduce((a, m) => a + (m.price || 0), 0);
        const start = typeof t.startGold === 'number' ? t.startGold : t.gold + spent;
        return { name: t.name, captain: t.captain, gold: start, startGold: start, members: {}, active: t.active !== false, cap: t.cap };
      });
      const pre = S.pre || {};
      const { auctionPids: pids, seq } = applyPre(teams, players, pre); // 사전 배정은 그대로 다시 적용
      const seed = generateSeed();
      const hash = await sha256Hex(seed);
      const prevRound = S.round;
      S = normalizeState({
        phase: 'ready',
        round: 1,
        paused: false,
        teams,
        players,
        orders: { r1: shuffleWithSeed(pids, seed) },
        results: {},
        shuffle: { r1: { hash, input: pids } },
        cursor: -1,
        current: null,
        seq,
        pre,
        lastEvent: { id: eventId(), type: 'restart' },
        official: S.official,
        game: (S.game || 1) + 1,
        lots: {},
        winner: null,
      });
      const act = teams.filter((t) => t.active);
      await commit(
        [
          [`━━ 같은 명단으로 다시 경매 (이전 판 ${prevRound}라운드에서 중단) ━━`, 'admin'],
          ...(seedLine ? [[`이전 판 시드 공개: ${seedLine}`, 'admin']] : []),
          [`시작 골드: ${act.map((t) => `${t.name} ${t.gold}`).join(' · ')}`, 'admin'],
          [`새 1라운드 셔플 시드 해시 공개: ${hash.slice(0, 16)}…`, 'admin'],
        ],
        { 'secrets/seeds': { r1: seed }, history: null, bidRequests: null }
      );
      lastHistory = null;
      toast('같은 명단으로 새 셔플을 만들었습니다');
    });
  }

  async function backToSetup() {
    if (!confirm('셔플을 취소하고 명단 수정으로 돌아갈까요? (취소 사실이 로그에 남고, 다시 확정하면 새 시드로 셔플합니다)')) return;
    await withBusy(async () => {
      const old = S.shuffle.r1?.hash || '';
      S.phase = 'setup';
      S.orders = { r1: [], r2: [] };
      S.shuffle = {};
      S.results = { r1: {}, r2: {}, r3: {} };
      await commit([[`1라운드 셔플 취소(명단 수정) — 취소된 해시 ${old.slice(0, 16)}…`, 'admin']], {
        'secrets/seeds': null,
      });
    });
  }

  function startRound() {
    if (S.phase !== 'ready') return;
    const now = fb.serverNow();
    S.phase = 'bidding';
    S.paused = false;
    S.cursor = -1;
    S.current = null;
    S.nextAt = now + 1500;
    commit([[`${S.round}라운드 경매 시작`, 'admin']]);
  }

  async function prepareRound2() {
    await withBusy(async () => {
      const input = unsoldOf(S, 1);
      const seed = generateSeed();
      const hash = await sha256Hex(seed);
      S.round = 2;
      S.phase = 'ready';
      S.cursor = -1;
      S.current = null;
      S.orders.r2 = shuffleWithSeed(input, seed);
      S.shuffle.r2 = { hash, input };
      await commit([[`2라운드 셔플 (유찰자 ${input.length}명) · 시드 해시 공개: ${hash.slice(0, 16)}…`, 'admin']], {
        'secrets/seeds/r2': seed,
      });
    });
  }

  async function prepareAssign() {
    await withBusy(async () => {
      const players = unsoldOf(S, 2);
      const slots = [];
      S.teams.forEach((t, i) => {
        for (let k = 0; k < slotsLeft(t); k++) slots.push(i);
      });
      if (!slots.length) throw new Error('남은 자리가 없습니다. 경매 종료를 눌러주세요.');
      const seed = generateSeed();
      const hash = await sha256Hex(seed);
      S.phase = 'assignReady';
      S.shuffle.r3 = { hash, input: { players, slots } };
      const extra = players.length > slots.length ? ` · 빈 자리 ${slots.length}개라 ${players.length - slots.length}명은 자리 없음` : '';
      await commit([[`랜덤 배분 준비 (${players.length}명${extra}) · 시드 해시 공개: ${hash.slice(0, 16)}…`, 'admin']], {
        'secrets/seeds/r3': seed,
      });
    });
  }

  async function revealSeeds() {
    const seeds = (await fb.get(R('secrets/seeds'))).val() || {};
    for (const k of ['r1', 'r2', 'r3']) if (S.shuffle[k] && seeds[k]) S.shuffle[k].seed = seeds[k];
  }

  async function runAssign() {
    await withBusy(async () => {
      const seed = (await fb.get(R('secrets/seeds/r3'))).val();
      if (!seed) throw new Error('랜덤 배분 시드를 찾을 수 없습니다');
      const { players, slots } = S.shuffle.r3.input;
      const snap = snapshotOf(S);
      const result = assignWithSeed(players, slots, seed);
      const logs = [];
      const left = [];
      for (const { pid, team } of result) {
        if (team == null) {
          // 빈 자리보다 유찰자가 많으면 셔플 뒤쪽 사람은 자리 없음
          S.results.r3[pid] = { status: 'noslot' };
          left.push(playerName(S, pid));
          continue;
        }
        S.teams[team].members[pid] = { price: 0, seq: ++S.seq, round: 3, random: true };
        S.results.r3[pid] = { status: 'random', team };
        logs.push([`랜덤 배분: ${playerName(S, pid)} → ${teamName(S, team)} (0골드)`, 'sold']);
      }
      if (left.length) logs.push([`자리 없음 ${left.length}명: ${left.join(', ')}`, 'info']);
      await revealSeeds();
      S.phase = 'done';
      S.current = null;
      S.lastEvent = { id: eventId(), type: 'random' };
      logs.push(['경매 종료 — 모든 시드 공개', 'admin']);
      await commit(logs, historyEntry('랜덤 배분', snap));
      await syncArchive();
    });
  }

  async function finishAuction() {
    await withBusy(async () => {
      const leftover = unsoldOf(S, S.round);
      const msg = leftover.length ? markNoSlot('r' + S.round, leftover) : '';
      if (msg) await commit([[msg, 'info']]);
      await revealSeeds();
      S.phase = 'done';
      S.current = null;
      await commit([['경매 종료 — 모든 시드 공개', 'admin']]);
      await syncArchive();
    });
  }

  // ---------- 본선 / 결과 보관함 ----------
  const archiveId = () => `${roomId}-${S.game || 1}`;
  const AR = () => fb.ref(db, 'archive/' + archiveId());
  /** 본선 + 종료 상태면 보관함에 저장(덮어쓰기), 아니면 이 판의 보관 기록을 지운다 */
  // allowRemove: 본선 체크를 끌 때만 통계 기록을 지운다 (되돌리기·다시 경매로는 지우지 않음)
  async function syncArchive(quiet = false, allowRemove = false) {
    const prev = (await fb.get(AR()).catch(() => null))?.val() || null;
    if (S.phase === 'done' && S.official) {
      // Firebase 는 값이 비어 있는(undefined) 칸이 하나라도 있으면 저장을 거부하므로 먼저 걸러낸다 (예: 유찰 매물의 낙찰가)
      const clean = JSON.parse(JSON.stringify(buildArchive(S, roomId)));
      // 경기 결과·우승 팀은 🛠 관리 탭에서 입력하므로, 이미 저장된 값이 있으면 그대로 둔다
      if (prev?.matches) clean.matches = prev.matches;
      await fb.set(AR(), {
        ...clean,
        hostUid: uid,
        createdAt: ctx.meta.createdAt || null,
        endedAt: prev?.endedAt || fb.serverTimestamp(),
        winner: typeof prev?.winner === 'number' ? prev.winner : typeof S.winner === 'number' ? S.winner : null,
      });
      if (!quiet) toast('본선 결과를 통계에 저장했습니다');
    } else if (prev && allowRemove) {
      await fb.remove(AR());
      toast('이 판의 결과를 통계에서 뺐습니다');
    }
  }
  async function toggleOfficial(on) {
    await withBusy(async () => {
      S.official = !!on;
      await commit([[on ? '본선으로 지정 (종료 시 통계에 기록)' : '연습으로 변경 (통계에 기록 안 함)', 'admin']]);
      if (S.phase === 'done') await syncArchive(false, true);
    });
  }
  async function setWinner(v) {
    await withBusy(async () => {
      S.winner = v === '' ? null : Number(v);
      await commit([[S.winner === null ? '우승 팀 지정 취소' : `🏆 우승: ${teamName(S, S.winner)}`, 'admin']]);
      if (S.official) await syncArchive();
    });
  }
  // ---------- 경기 결과 ----------
  async function saveMatch(m) {
    let ok = false;
    await withBusy(async () => {
      if (S.phase !== 'done') throw new Error('경기 결과는 경매가 끝난 뒤에 입력할 수 있습니다');
      const id = 'm' + Date.now().toString(36) + randomToken(2);
      S.matches = { ...(S.matches || {}), [id]: { a: m.a, b: m.b, sa: m.sa, sb: m.sb, final: !!m.final, at: Date.now() } };
      const w = m.sa > m.sb ? m.a : m.b;
      const logs = [[`⚔️ 경기 결과${m.final ? ' (결승)' : ''}: ${teamName(S, m.a)} ${m.sa} : ${m.sb} ${teamName(S, m.b)}`, 'admin']];
      if (m.final) {
        S.winner = w;
        logs.push([`🏆 우승: ${teamName(S, w)}`, 'admin']);
      }
      await commit(logs);
      if (S.official) await syncArchive(true);
      ok = true;
      toast(m.final ? `🏆 ${teamName(S, w)} 우승으로 기록했습니다` : '경기 결과를 저장했습니다');
    });
    return ok;
  }
  async function deleteMatch(id) {
    await withBusy(async () => {
      const m = S.matches?.[id];
      if (!m) return;
      const next = { ...S.matches };
      delete next[id];
      S.matches = next;
      const logs = [[`경기 기록 삭제: ${teamName(S, m.a)} ${m.sa} : ${m.sb} ${teamName(S, m.b)}${m.final ? ' (결승)' : ''}`, 'admin']];
      // 지운 경기가 우승을 정한 결승이었고 다른 결승 기록이 없으면 우승도 미정으로
      const w = m.sa > m.sb ? m.a : m.b;
      if (m.final && S.winner === w && !Object.values(next).some((x) => x.final)) {
        S.winner = null;
        logs.push(['우승 팀 지정 취소 (결승 기록 삭제)', 'admin']);
      }
      await commit(logs);
      if (S.official) await syncArchive(true);
    });
  }
  ctx.matchApi = {
    save: (m) => (active ? saveMatch(m) : (toast('이 탭은 진행 권한이 없습니다', 'error'), false)),
    del: (id) => active && deleteMatch(id),
  };

  async function deleteRoom() {
    if (!confirm(`방 ${roomId}를 완전히 삭제할까요?\n\n로그·채팅·셔플 기록이 모두 사라지고, 팀장·관전자 링크도 더 이상 열리지 않습니다.\n(본선으로 저장된 결과는 통계에 그대로 남습니다)`)) return;
    try {
      await fb.update(fb.ref(db), { [`rooms/${roomId}`]: null, [`roomIndex/${roomId}`]: null });
      location.href = './';
    } catch (e) {
      toast('삭제 실패: ' + e.message, 'error');
    }
  }

  function adjustGold(team, delta, reason) {
    const t = S.teams[team];
    if (!Number.isInteger(delta) || delta === 0) return toast('변경할 골드를 정수로 입력하세요', 'error');
    if (!reason) return toast('사유를 입력하세요', 'error');
    if (t.gold + delta < 0) return toast('골드는 0 미만이 될 수 없습니다', 'error');
    const label = `골드 조정: ${t.name} ${delta > 0 ? '+' : ''}${delta} (${reason}) → ${t.gold + delta}`;
    const extra = historyEntry(label, snapshotOf(S));
    t.gold += delta;
    commit([[label, 'admin']], extra);
    return true;
  }

  async function undo() {
    if (!lastHistory) return;
    if (!confirm(`되돌리기: "${lastHistory.label}"\n이 작업을 취소할까요? (진행 중이면 일시정지 상태로 복구됩니다)`)) return;
    const target = lastHistory;
    await withBusy(async () => {
      const h = (await fb.get(R('history/' + target.key))).val();
      if (!h) throw new Error('되돌릴 기록이 없습니다');
      S = normalizeState(h.state);
      if (S.phase === 'bidding') S.paused = true;
      S.lastEvent = { id: eventId(), type: 'undo', text: h.label };
      await commit([[`되돌리기: ${h.label}`, 'undo']], { ['history/' + target.key]: null });
      await syncArchive(); // 되돌려도 이미 저장된 통계 기록은 지우지 않음 (지우려면 본선 체크 해제)
    });
  }

  async function releaseSeat(i) {
    if (!confirm(`${teamName(S, i)} 팀장 기기 연결을 해제할까요? 해제 후 팀장 링크로 다시 접속한 첫 기기가 연결됩니다.`)) return;
    await commit([[`${teamName(S, i)} 팀장 기기 연결 해제`, 'admin']], {
      [`seats/${i}`]: null,
      [`seatProofs/${i}`]: null,
      [`presence/${i}`]: null,
    });
    toast('연결 해제됨');
  }

  // ---------- 진행자 패널 UI ----------
  slot.innerHTML = `
    <section class="card host-panel">
      <div class="card-head"><h2>🎙 진행자 패널</h2><span class="muted small">방 코드 <b>${esc(roomId)}</b></span></div>
      <div id="hpControls" class="hp-controls"></div>
      <div id="hpSetup"></div>
      <div class="inactive-overlay hidden" id="hpInactive">
        <p>다른 탭(또는 기기)에서 진행자 화면이 열려 이 탭은 심판 역할을 멈췄습니다.</p>
        <button class="btn primary" id="hpTakeover">이 탭에서 다시 진행</button>
      </div>
    </section>`;

  // 참가 링크 · 골드 조정은 팀 목록 아래 별도 카드로 (자주 안 쓰는 기능)
  const slotBottom = document.getElementById('roleSlotBottom');
  slotBottom.innerHTML = `
    <section class="card host-panel host-extra">
      <details class="hp-sec" id="hpLinkSec" open>
        <summary>참가 링크 · 팀장 기기 관리</summary>
        <label class="chk"><input type="checkbox" id="hpIso" /> 로컬 테스트용 링크 (<code>&amp;iso=1</code>: 탭마다 별도 익명 계정)</label>
        <div id="hpLinks"></div>
      </details>
      <details class="hp-sec" id="hpGoldSec">
        <summary>골드 수동 조정</summary>
        <form id="goldForm" class="gold-form">
          <select name="team"></select>
          <input name="delta" type="number" step="10" placeholder="+50 또는 -30" required />
          <input name="reason" placeholder="사유 (로그에 기록됨)" required />
          <button class="btn" type="submit">적용</button>
        </form>
      </details>
      <details class="hp-sec">
        <summary>방 관리</summary>
        <p class="muted small">방 데이터는 만든 지 하루가 지나면 다음에 새 방을 만들 때 자동으로 지워집니다. 본선 결과는 통계에 따로 남습니다.</p>
        <button class="btn danger" id="hpDelete" type="button">🗑 이 방 지금 삭제</button>
      </details>
    </section>`;
  slotBottom.querySelector('#hpDelete').addEventListener('click', () => deleteRoom());

  const $ = (sel) => slot.querySelector(sel) || slotBottom.querySelector(sel);

  function showInactive() {
    $('#hpInactive').classList.remove('hidden');
  }
  $('#hpTakeover').addEventListener('click', async () => {
    await fb.update(R('meta'), { hostSession: randomToken(6) });
    location.reload();
  });

  // 컨트롤 버튼 (상태가 바뀔 때만 다시 그림)
  let ctrlSig = '';
  function renderControls(force = false) {
    const u1 = S.phase === 'roundEnd' ? unsoldOf(S, S.round).length : 0;
    const sig = [S.phase, S.paused, S.round, u1, lastHistory?.key, busy, S.official, S.winner, S.game].join('|');
    if (!force && sig === ctrlSig) return;
    ctrlSig = sig;
    const b = [];
    const dis = busy ? 'disabled' : '';
    switch (S.phase) {
      case 'setup':
        b.push(`<p class="muted">아래에 명단을 입력하고 확정하면 1라운드 셔플 순서와 시드 해시가 공개됩니다.</p>`);
        break;
      case 'ready':
        b.push(`<button class="btn primary big" data-act="start" ${dis}>▶ ${S.round}라운드 경매 시작</button>`);
        if (S.round === 1) b.push(`<button class="btn ghost" data-act="back" ${dis}>명단 수정으로 돌아가기</button>`);
        break;
      case 'bidding':
        b.push(
          S.paused
            ? `<button class="btn primary big" data-act="resume">▶ 재개</button>`
            : `<button class="btn warn big" data-act="pause">⏸ 일시정지</button>`
        );
        break;
      case 'roundEnd':
        if (u1 === 0) b.push(`<button class="btn primary big" data-act="finish" ${dis}>🏁 경매 종료 (시드 공개)</button>`);
        else if (totalSlotsLeft(S) <= 0)
          b.push(`<button class="btn primary big" data-act="finish" ${dis}>🏁 경매 종료 (남은 ${u1}명 자리 없음)</button>`);
        else if (S.round === 1)
          b.push(`<button class="btn primary big" data-act="r2" ${dis}>🔀 2라운드 준비 (유찰 ${u1}명 셔플)</button>`);
        else b.push(`<button class="btn primary big" data-act="assignPrep" ${dis}>🎲 랜덤 배분 준비 (유찰 ${u1}명)</button>`);
        break;
      case 'assignReady':
        b.push(`<button class="btn primary big" data-act="assign" ${dis}>🎲 랜덤 배분 실행</button>`);
        b.push(`<p class="muted small">시드 해시가 공개되었습니다. 실행하면 유찰자가 빈 자리에 0골드로 배분되고 모든 시드가 공개됩니다.</p>`);
        break;
      case 'done':
        b.push(`<p class="good">경매가 종료되었습니다. 모든 시드가 공개되었습니다.</p>`);
        b.push(`<p class="muted small">⚔️ 경기 결과와 🏆 우승 팀은 상단 <b>🛠 관리</b> 탭에서 입력하세요. (방은 하루 뒤 자동 정리되지만 기록은 남습니다)</p>`);
        break;
    }
    b.push(`<label class="chk official-toggle ${S.official ? 'on' : ''}" title="본선으로 지정하면 경매가 끝날 때 결과가 데이터 탭 통계에 저장됩니다">
      <input type="checkbox" data-official ${S.official ? 'checked' : ''} ${dis} /> 🏆 본선 <span class="muted small">${S.official ? '(종료 시 통계에 기록)' : '(연습 · 기록 안 함)'}</span></label>`);
    if (S.phase !== 'setup' && !(S.phase === 'ready' && S.round === 1 && !S.seq) && !(S.phase === 'bidding' && !S.paused)) {
      b.push(`<button class="btn ghost restart" data-act="restart" ${dis} title="팀장·골드·명단은 그대로, 셔플만 새로">🔁 같은 명단으로 다시 경매</button>`);
    }
    if (lastHistory) {
      b.push(`<button class="btn ghost" data-act="undo" ${dis} title="${esc(lastHistory.label)}">↶ 되돌리기: ${esc(
        lastHistory.label.length > 28 ? lastHistory.label.slice(0, 28) + '…' : lastHistory.label
      )}</button>`);
    }
    $('#hpControls').innerHTML = b.join('');
    $('#hpGoldSec').classList.toggle('hidden', S.phase === 'setup');
    renderSetup();
  }
  $('#hpControls').addEventListener('change', (e) => {
    if (!active) return;
    if (e.target.matches('[data-official]')) {
      const on = e.target.checked;
      if (!on && S.phase === 'done' && !confirm('연습으로 바꾸면 이 판의 결과가 경기 결과까지 통째로 통계에서 빠집니다. 바꿀까요?')) {
        e.target.checked = true;
        return;
      }
      toggleOfficial(on);
    } else if (e.target.matches('[data-winner]')) setWinner(e.target.value);
  });
  $('#hpControls').addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act || !active) return;
    ({
      start: startRound,
      back: backToSetup,
      pause: () => pause(),
      resume,
      r2: prepareRound2,
      assignPrep: prepareAssign,
      assign: () => confirm('랜덤 배분을 실행할까요?') && runAssign(),
      finish: () => confirm('경매를 종료하고 시드를 공개할까요?') && finishAuction(),
      undo,
      restart: restartAuction,
    })[act]?.();
  });

  // 붙여넣기 한 줄 해석: "1.닉네임(희망 라인)-하고싶은말" → { name, memo: "희망 라인 - 하고싶은말" }
  function parsePasteLine(raw) {
    let line = String(raw).trim().replace(/^\d+\s*[.)\]:．]\s*/, '').trim(); // 앞 번호 제거
    if (!line) return null;
    let name, lane = '', msg = '';
    const m = line.match(/^(.+?)\s*[(（]([^)）]*)[)）]\s*(?:[-–—~:]\s*(.*))?$/);
    if (m) [, name, lane, msg = ''] = m;
    else if (/\s*[-–—]\s*/.test(line)) [name, msg] = line.split(/\s*[-–—]\s*(.*)/s);
    else [name, ...msg] = line.split(/\s*[\/\t,|]\s*/), (msg = msg.join(' / '));
    name = (name || '').trim().slice(0, 20);
    if (!name) return null;
    const memo = [lane.trim(), (msg || '').trim()].filter(Boolean).join(' - ').slice(0, 60);
    return { name, memo };
  }

  // 명단 입력 폼
  const DRAFT_KEY = 'auction-roster-' + roomId;
  let setupShown = false;
  function renderSetup() {
    const box = $('#hpSetup');
    if (S.phase !== 'setup') {
      box.innerHTML = '';
      setupShown = false;
      if (ctx.setupPreview) {
        ctx.setupPreview = null;
        ctx.emit('setupPreview');
      }
      return;
    }
    if (setupShown) return;
    setupShown = true;
    let draft = null;
    try {
      draft = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
    } catch {}
    const pids = Object.keys(S.players).sort();
    const tv = (i, f) =>
      draft?.teams?.[i]?.[f] ??
      (f === 'name' ? (S.teams[i].name !== DEFAULT_TEAM_NAMES[i] ? S.teams[i].name : '') : f === 'gold' ? S.teams[i].gold ?? START_GOLD : S.teams[i].captain) ??
      '';
    const pv = (j, f) => draft?.players?.[j]?.[f] ?? S.players[pids[j]]?.[f] ?? '';
    box.innerHTML = `
      <form id="rosterForm" class="roster">
        <h3>팀장 (최대 ${TEAM_COUNT}명)</h3>
        <div class="roster-grid">
          ${Array.from({ length: TEAM_COUNT }, (_, i) => `
            <div class="rrow team-row" style="--tc:${TEAM_COLORS[i]}">
              <span class="idx team">${i + 1}</span>
              <input name="tname${i}" placeholder="팀 이름 (${DEFAULT_TEAM_NAMES[i]})" value="${esc(tv(i, 'name'))}" maxlength="12" />
              <input name="tcap${i}" placeholder="팀장 이름 (비우면 이 팀 제외)" value="${esc(tv(i, 'captain'))}" maxlength="20" />
              <label class="gold-in" title="시작 골드 (${BID_STEP} 단위)"><input name="tgold${i}" type="number" inputmode="numeric" min="0" max="99990" step="${BID_STEP}" value="${esc(tv(i, 'gold'))}" /><span>G</span></label>
            </div>`).join('')}
        </div>
        <p class="muted small roster-note">팀장 칸을 비워 둔 팀은 이번 경매에서 빠집니다 (최소 2팀). 팀마다 시작 골드를 다르게 정할 수 있습니다 (기본 ${START_GOLD}, ${BID_STEP} 단위). 팀은 팀장 포함 최대 5명입니다.</p>
        <div class="rec-gold hidden" id="recGold"></div>
        <h3>팀원 (최대 ${PLAYER_COUNT}명 · 빈 칸은 무시)
          <span class="h3-actions">
            <button type="button" class="btn sm ghost" id="btnPaste">한 번에 붙여넣기</button>
            <button type="button" class="btn sm ghost" id="btnSample">샘플 채우기</button>
          </span>
        </h3>
        <div id="pasteBox" class="hidden">
          <textarea id="pasteArea" rows="8" placeholder="한 줄에 한 명씩: 닉네임(희망 라인)-하고싶은말\n예)\n1.외도(전라인)\n2.빡꾸(서폿)-서폿 장인입니다\n앞 번호, 하고싶은말, 빈 줄은 있어도 되고 없어도 됩니다"></textarea>
          <button type="button" class="btn sm" id="btnPasteApply">적용</button>
        </div>
        <div class="roster-grid">
          ${Array.from({ length: PLAYER_COUNT }, (_, j) => `
            <div class="rrow player-row ${pv(j, 'team') !== '' ? 'pre' : ''}">
              <span class="idx">${j + 1}</span>
              <input name="pname${j}" placeholder="이름" value="${esc(pv(j, 'name'))}" maxlength="20" />
              <input name="pmemo${j}" placeholder="희망 라인 - 하고싶은말 (선택)" value="${esc(pv(j, 'memo'))}" maxlength="60" />
              <select name="pteam${j}" class="pre-team" title="경매 없이 미리 팀에 넣기">
                <option value="">경매</option>
                ${Array.from({ length: TEAM_COUNT }, (_, i) => `<option value="${i}" ${String(pv(j, 'team')) === String(i) ? 'selected' : ''}>→ ${i + 1}번 팀</option>`).join('')}
              </select>
              <label class="gold-in pre-price" title="사전 배정 가격 (그 팀 골드에서 차감)"><input name="pprice${j}" type="number" inputmode="numeric" min="0" step="${BID_STEP}" value="${esc(pv(j, 'price') === '' ? 0 : pv(j, 'price'))}" /><span>G</span></label>
            </div>`).join('')}
        </div>
        <p class="muted small roster-note">오른쪽에서 팀을 고르면 그 사람은 경매 없이 그 팀으로 바로 들어갑니다 (사전 배정). 가격을 넣으면 그 팀 골드에서 미리 빠집니다.</p>
        <button type="submit" class="btn primary big">✅ 명단 확정 &amp; 1라운드 셔플</button>
      </form>`;
    const form = $('#rosterForm');
    const readForm = () => {
      const f = new FormData(form);
      return {
        teams: Array.from({ length: TEAM_COUNT }, (_, i) => ({
          name: String(f.get('tname' + i) || '').trim(),
          captain: String(f.get('tcap' + i) || '').trim(),
          gold: String(f.get('tgold' + i) ?? '').trim(),
        })),
        players: Array.from({ length: PLAYER_COUNT }, (_, j) => ({
          name: String(f.get('pname' + j) || '').trim(),
          memo: String(f.get('pmemo' + j) || '').trim(),
          team: String(f.get('pteam' + j) ?? ''),
          price: String(f.get('pprice' + j) ?? '0').trim(),
        })),
      };
    };
    const syncPreview = () => {
      const d = readForm();
      ctx.setupPreview = d.teams.map((t, i) => ({ name: t.name || DEFAULT_TEAM_NAMES[i], captain: t.captain, gold: t.gold, active: !!t.captain }));
      // 사전 배정 선택칸의 팀 이름을 입력 중인 값으로 갱신
      form.querySelectorAll('.pre-team').forEach((sel) =>
        [...sel.options].slice(1).forEach((o, i) => (o.textContent = `→ ${d.teams[i].name || DEFAULT_TEAM_NAMES[i]}${d.teams[i].captain ? '' : ' (제외)'}`))
      );
      ctx.emit('setupPreview');
      updateRec(d);
      return d;
    };
    // 💡 추천 시작 골드: 팀장의 역대 몸값(상대 지수)이 높을수록 덜 받는다 (절반 보정)
    let lastRecs = [];
    function updateRec(d = readForm()) {
      const box = form.querySelector('#recGold');
      const caps = d.teams.map((t, i) => ({ i, name: t.captain, label: t.name || DEFAULT_TEAM_NAMES[i] })).filter((c) => c.name);
      if (caps.length < 2) {
        box.classList.add('hidden');
        lastRecs = [];
        return;
      }
      const filled = d.players.filter((p) => p.name).length;
      const capN = Math.min(MEMBERS_PER_TEAM, Math.ceil(Math.max(1, filled) / caps.length));
      const playing = Math.min(filled || caps.length * MEMBERS_PER_TEAM, capN * caps.length);
      lastRecs = recommendGold(caps, histPlayers, playing, { base: START_GOLD, step: BID_STEP }); // 1000골드 기준
      box.classList.remove('hidden');
      box.innerHTML = `<span class="rg-title">💡 추천 시작 골드</span>
        ${lastRecs
          .map(
            (r) => `<span class="rg-chip" title="${esc(r.name)}: ${r.n ? `역대 몸값 지수 ${Math.round(r.raw)} (${r.n}회)` : '경매 기록 없음 → 평균(100)으로 가정'} → 보정 ${Math.round(r.shrunk)}">
              <span class="rg-team" style="--tc:${TEAM_COLORS[r.i]}">${esc(r.label)}</span> ${esc(r.name)} <b>${r.gold}</b></span>`
          )
          .join('')}
        <button type="button" class="btn sm" id="recApply">모두 적용</button>
        <span class="muted small rg-note">팀장도 팀원 한 명으로 보고, 역대 몸값이 높을수록 덜 받게 계산 (기록이 적으면 평균 쪽으로 보정 · 절반만 반영)</span>`;
      box.querySelector('#recApply').onclick = () => {
        for (const r of lastRecs) form.elements['tgold' + r.i].value = r.gold;
        form.dispatchEvent(new Event('input'));
        toast('추천 시작 골드를 적용했습니다');
      };
    }
    refreshRec = () => form.isConnected && updateRec();
    form.addEventListener('input', (e) => {
      if (e.target?.classList?.contains('pre-team')) e.target.closest('.rrow').classList.toggle('pre', e.target.value !== '');
      const d = syncPreview();
      try {
        localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
      } catch {}
    });
    syncPreview();
    $('#btnPaste').addEventListener('click', () => $('#pasteBox').classList.toggle('hidden'));
    $('#btnPasteApply').addEventListener('click', () => {
      const people = $('#pasteArea').value.split('\n').map(parsePasteLine).filter(Boolean);
      if (!people.length) return toast('인식된 이름이 없습니다', 'error');
      for (let j = 0; j < PLAYER_COUNT; j++) {
        form.elements['pname' + j].value = people[j]?.name || '';
        form.elements['pmemo' + j].value = people[j]?.memo || '';
      }
      form.dispatchEvent(new Event('input'));
      $('#pasteBox').classList.add('hidden');
      if (people.length > PLAYER_COUNT) {
        const extra = people.slice(PLAYER_COUNT).map((p) => p.name).join(', ');
        toast(`${people.length}명 중 앞 ${PLAYER_COUNT}명만 넣었습니다. 빠진 사람: ${extra}`, 'error');
      } else if (people.length < PLAYER_COUNT) toast(`${people.length}명 입력됨 · ${PLAYER_COUNT - people.length}자리 비어 있음`);
      else toast(`${PLAYER_COUNT}명 입력 완료`);
    });
    $('#btnSample').addEventListener('click', () => {
      const pos = ['탑', '정글', '미드', '원딜', '서폿'];
      const tier = ['아이언', '브론즈', '실버', '골드', '플래티넘', '에메랄드', '다이아'];
      const caps = ['가렌', '아리', '리신', '징크스'];
      for (let i = 0; i < TEAM_COUNT; i++) {
        form.elements['tname' + i].value = DEFAULT_TEAM_NAMES[i];
        form.elements['tcap' + i].value = caps[i] || ''; // 샘플은 4팀
        form.elements['tgold' + i].value = START_GOLD;
      }
      for (let j = 0; j < PLAYER_COUNT; j++) {
        const on = j < caps.length * MEMBERS_PER_TEAM; // 샘플은 16명
        form.elements['pname' + j].value = on ? `선수${String(j + 1).padStart(2, '0')}` : '';
        form.elements['pmemo' + j].value = on ? `${pos[j % 5]} / ${tier[(j * 3) % tier.length]}` : '';
        form.elements['pteam' + j].value = '';
        form.elements['pteam' + j].closest('.rrow').classList.remove('pre');
      }
      form.dispatchEvent(new Event('input'));
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const d = readForm();
      const activeIdx = d.teams.map((t, i) => (t.captain ? i : -1)).filter((i) => i >= 0);
      if (activeIdx.length < 2) return toast('팀장을 2명 이상 입력하세요', 'error');
      const filled = d.players.filter((p) => p.name);
      if (!filled.length) return toast('팀원을 1명 이상 입력하세요', 'error');
      const orphan = d.players.findIndex((p) => !p.name && p.memo);
      if (orphan >= 0) return toast(`${orphan + 1}번 팀원 칸에 이름 없이 메모만 있습니다`, 'error');
      const names = filled.map((p) => p.name);
      const all = [...names, ...activeIdx.map((i) => d.teams[i].captain)];
      if (new Set(all).size !== all.length && !confirm('중복된 이름이 있습니다. 그래도 진행할까요?')) return;
      // 팀당 정원: 팀장 포함 5명(팀원 4명)이 최대. 인원이 적으면 고르게 나눈다
      const cap = Math.min(MEMBERS_PER_TEAM, Math.ceil(filled.length / activeIdx.length));
      const over = filled.length - cap * activeIdx.length;
      if (!confirm(`팀 ${activeIdx.length}개 · 팀원 ${filled.length}명 (팀당 최대 ${cap}명, 팀장 포함 ${cap + 1}명)으로 확정할까요?` + (over > 0 ? `\n\n자리가 ${cap * activeIdx.length}개라 ${over}명은 '자리 없음'으로 빠지게 됩니다 (경매 순서·랜덤 배분 결과에 따라).` : '') + '\n\n확정하면 1라운드 셔플 순서가 공개됩니다.')) return;
      const golds = d.teams.map((t) => (t.gold === '' ? START_GOLD : Number(t.gold)));
      const badGold = golds.findIndex((g, i) => d.teams[i].captain && (!Number.isInteger(g) || g < 0 || g > 99990 || g % BID_STEP !== 0));
      if (badGold >= 0) return toast(`${badGold + 1}번 팀 시작 골드는 0~99990 사이 ${BID_STEP} 단위로 입력하세요`, 'error');
      const teams = d.teams.map((t, i) => {
        const active = !!t.captain;
        return { name: t.name || DEFAULT_TEAM_NAMES[i], captain: t.captain, gold: active ? golds[i] : 0, active, cap: active ? cap : 0 };
      });
      const players = {};
      const pre = {};
      filled.forEach((p, j) => {
        const pid = 'p' + String(j).padStart(2, '0');
        players[pid] = { name: p.name, memo: p.memo };
        if (p.team !== '') pre[pid] = { team: Number(p.team), price: p.price === '' ? 0 : Number(p.price) };
      });
      // 사전 배정 검사
      for (const [pid, a] of Object.entries(pre)) {
        const nm = players[pid].name;
        if (!teams[a.team]?.active) return toast(`${nm}: ${a.team + 1}번 팀은 팀장이 없어서 이번 경매에서 빠진 팀입니다`, 'error');
        if (!Number.isInteger(a.price) || a.price < 0 || a.price % BID_STEP !== 0) return toast(`${nm}: 사전 배정 가격은 0 이상 ${BID_STEP} 단위로 입력하세요`, 'error');
      }
      for (const i of activeIdx) {
        const mine = Object.values(pre).filter((a) => a.team === i);
        if (mine.length > cap) return toast(`${teams[i].name}: 사전 배정 ${mine.length}명이 팀당 정원 ${cap}명을 넘습니다`, 'error');
        const cost = mine.reduce((s, a) => s + a.price, 0);
        if (cost > teams[i].gold) return toast(`${teams[i].name}: 사전 배정 가격 합계 ${cost}가 시작 골드 ${teams[i].gold}보다 많습니다`, 'error');
      }
      if (Object.keys(pre).length >= filled.length) return toast('경매할 팀원이 1명 이상 남아 있어야 합니다', 'error');
      confirmRoster(teams, players, pre);
    });
  }

  // 링크 + 기기 관리
  const base = location.origin + location.pathname;
  function renderLinks() {
    const iso = $('#hpIso').checked ? '&iso=1' : '';
    const seats = ctx.seats || {};
    const pres = ctx.presence || {};
    const rows = [];
    for (let i = 0; i < TEAM_COUNT; i++) {
      if (S.teams[i].active === false) continue;
      const url = `${base}?room=${roomId}&role=captain&team=${i}&token=${tokens[i]}${iso}`;
      const seated = !!seats[i];
      const status = seated ? (pres[i] ? '<span class="good">● 연결됨</span>' : '<span class="muted">● 기기 등록됨(오프라인)</span>') : '<span class="muted">○ 미연결</span>';
      rows.push(`<div class="link-row" style="--tc:${TEAM_COLORS[i]}">
        <div class="lr-top"><span class="team-chip sm">${esc(teamName(S, i))} 팀장</span>${status}
          ${seated ? `<button class="btn sm ghost" data-release="${i}">연결 해제</button>` : ''}</div>
        <div class="row"><input readonly value="${esc(url)}" /><button class="btn sm" data-copy="${esc(url)}">복사</button></div>
      </div>`);
    }
    const vurl = `${base}?room=${roomId}&role=viewer${iso}`;
    rows.push(`<div class="link-row"><div class="lr-top"><span class="team-chip sm" style="--tc:#8b93a7">관전자</span><span class="muted small">누구나 공유 가능</span></div>
      <div class="row"><input readonly value="${esc(vurl)}" /><button class="btn sm" data-copy="${esc(vurl)}">복사</button></div></div>`);
    rows.push(`<p class="muted small">⚠️ 팀장 링크에는 비밀 토큰이 들어 있습니다. 해당 팀장에게만 따로 보내세요.</p>`);
    $('#hpLinks').innerHTML = rows.join('');
  }
  $('#hpIso').addEventListener('change', renderLinks);
  $('#hpLinks').addEventListener('click', (e) => {
    const c = e.target.closest('[data-copy]');
    if (c) {
      navigator.clipboard.writeText(c.dataset.copy).then(
        () => toast('복사됨'),
        () => toast('복사 실패 — 직접 선택해서 복사하세요', 'error')
      );
    }
    const r = e.target.closest('[data-release]');
    if (r) releaseSeat(Number(r.dataset.release));
  });

  // 골드 조정
  function renderGoldSelect() {
    const sel = $('#goldForm select');
    const v = sel.value;
    sel.innerHTML = activeTeamIdx(S).map((i) => `<option value="${i}">${esc(S.teams[i].name)} (${S.teams[i].gold})</option>`).join('');
    if (v) sel.value = v;
  }
  $('#goldForm').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!active) return;
    const f = new FormData(e.target);
    const ok = adjustGold(Number(f.get('team')), Number(f.get('delta')), String(f.get('reason') || '').trim());
    if (ok) e.target.reset();
  });

  // 되돌리기 대상(가장 최근 스냅샷)
  fb.onValue(fb.query(R('history'), fb.limitToLast(1)), (s) => {
    let last = null;
    s.forEach((c) => {
      last = { key: c.key, label: c.val()?.label || '' };
    });
    lastHistory = last;
    renderControls();
  });

  ctx.on('state', () => {
    renderControls();
    renderGoldSelect();
    renderLinks();
  });
  ctx.on('seats', renderLinks);
  ctx.on('presence', renderLinks);
  renderControls(true);
  renderGoldSelect();
  renderLinks();
  ctx.emit('matchApi');
}

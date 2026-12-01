// 경매 규칙 상수 + 상태 정규화 + 공용 헬퍼

export const TEAM_COUNT = 6; // 팀장 최대 인원
export const MEMBERS_PER_TEAM = 4; // 팀장 포함 5명이 최대
export const PLAYER_COUNT = TEAM_COUNT * MEMBERS_PER_TEAM; // 24 (자리보다 많으면 일부는 '자리 없음')
export const START_GOLD = 1000;
export const BID_STEP = 10;

export const FIRST_MS = 15000;     // 매물 시작 타이머
export const BID_MS = 7000;        // 입찰 후 리셋 타이머
export const GRACE_MS = 400;       // 마감 직전 입찰이 네트워크로 늦게 도착하는 것을 기다리는 여유
export const INTERLUDE_MS = 3000;  // 낙찰/유찰 후 다음 매물까지 간격
export const MIN_RESUME_MS = 3000; // 재개 시 최소 남은 시간

export const TEAM_COLORS = ['#ff4d6d', '#3b9cff', '#2fd47a', '#ffb020', '#a78bfa', '#22d3ee'];
export const DEFAULT_TEAM_NAMES = ['A팀', 'B팀', 'C팀', 'D팀', 'E팀', 'F팀'];

/** Firebase 는 배열을 객체로 돌려주거나 빈 배열을 지워버릴 수 있어서 정리한다 */
export function asArray(v) {
  if (v == null) return [];
  if (Array.isArray(v)) return v.filter((x) => x != null);
  return Object.keys(v)
    .sort((a, b) => Number(a) - Number(b))
    .map((k) => v[k]);
}

export function normalizeState(raw) {
  const s = raw ? JSON.parse(JSON.stringify(raw)) : {};
  s.phase = s.phase || 'setup';
  s.round = s.round || 1;
  s.paused = !!s.paused;
  const teams = asArray(s.teams);
  s.teams = Array.from({ length: TEAM_COUNT }, (_, i) => {
    const t = teams[i] || {};
    return {
      name: t.name || DEFAULT_TEAM_NAMES[i],
      captain: t.captain || '',
      gold: typeof t.gold === 'number' ? t.gold : START_GOLD,
      members: t.members || {},
      // 팀장을 비워 둔 팀은 false (경매에서 빠짐). 예전(4팀) 방에 없는 5·6번 팀은 명단 입력 중이 아니면 빠진 팀으로 본다
      active: teams[i] ? t.active !== false : s.phase === 'setup',
      cap: typeof t.cap === 'number' ? t.cap : MEMBERS_PER_TEAM, // 이 팀의 팀원 정원
      ...(typeof t.startGold === 'number' ? { startGold: t.startGold } : {}), // 명단 확정 때의 시작 골드 (다시 경매용)
    };
  });
  s.players = s.players || {};
  s.orders = s.orders || {};
  s.orders.r1 = asArray(s.orders.r1);
  s.orders.r2 = asArray(s.orders.r2);
  s.results = s.results || {};
  for (const r of ['r1', 'r2', 'r3']) s.results[r] = s.results[r] || {};
  s.shuffle = s.shuffle || {};
  if (s.shuffle.r1) s.shuffle.r1.input = asArray(s.shuffle.r1.input);
  if (s.shuffle.r2) s.shuffle.r2.input = asArray(s.shuffle.r2.input);
  if (s.shuffle.r3) {
    const inp = s.shuffle.r3.input || {};
    s.shuffle.r3.input = { players: asArray(inp.players), slots: asArray(inp.slots) };
  }
  if (s.current) {
    s.current.high = s.current.high || null;
    s.current.bids = asArray(s.current.bids);
  } else s.current = null;
  s.official = !!s.official; // 본선 여부 (true 면 종료 시 결과 보관함에 저장)
  s.game = s.game || 1; // 같은 방에서 '다시 경매'한 횟수 (보관함 키에 사용)
  s.lots = s.lots || {}; // 매물별 기록 (입찰 과정 포함)
  s.winner = typeof s.winner === 'number' ? s.winner : null; // 내전 우승 팀
  s.matches = s.matches && typeof s.matches === 'object' ? s.matches : {}; // 경기 결과 {id: {a, b, sa, sb, final, at}}
  s.cursor = typeof s.cursor === 'number' ? s.cursor : -1;
  s.seq = s.seq || 0;
  s.nextAt = s.nextAt || 0;
  s.lastEvent = s.lastEvent || null;
  return s;
}

export const clone = (o) => JSON.parse(JSON.stringify(o));

export function membersOf(team) {
  return Object.entries(team.members || {})
    .map(([pid, m]) => ({ pid, ...m }))
    .sort((a, b) => (a.seq || 0) - (b.seq || 0));
}
export const memberCount = (team) => Object.keys(team.members || {}).length;
export const teamCap = (team) => (team.active === false ? 0 : typeof team.cap === 'number' ? team.cap : MEMBERS_PER_TEAM);
export const slotsLeft = (team) => teamCap(team) - memberCount(team);
export const activeTeamIdx = (S) => S.teams.map((t, i) => (t.active === false ? -1 : i)).filter((i) => i >= 0);
/** 참가 팀 전체의 남은 자리 수 */
export const totalSlotsLeft = (S) => activeTeamIdx(S).reduce((a, i) => a + Math.max(0, slotsLeft(S.teams[i])), 0);
export const teamName = (S, i) => S.teams[i]?.name || DEFAULT_TEAM_NAMES[i];
export const playerName = (S, pid) => S.players[pid]?.name || pid;
export const playerMemo = (S, pid) => S.players[pid]?.memo || '';

export function finalResult(S, pid) {
  return S.results.r3[pid] || S.results.r2[pid] || S.results.r1[pid] || null;
}
export function unsoldOf(S, round) {
  const key = 'r' + round;
  return (S.orders[key] || []).filter((pid) => S.results[key][pid]?.status === 'unsold');
}
export const currentHigh = (S) => S.current?.high?.amount || 0;
export const minBid = (S) => currentHigh(S) + BID_STEP;

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const ALNUM = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function randomId(len = 6) {
  const b = new Uint8Array(len);
  crypto.getRandomValues(b);
  return [...b].map((x) => ALNUM[x % ALNUM.length]).join('');
}
export function randomToken(bytes = 12) {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}
export const eventId = () => Date.now().toString(36) + randomToken(3);

export function toast(msg, kind = 'info') {
  const box = document.getElementById('toast');
  if (!box) return;
  const el = document.createElement('div');
  el.className = 'toast-item ' + kind;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.classList.add('out'), 2800);
  setTimeout(() => el.remove(), 3300);
}

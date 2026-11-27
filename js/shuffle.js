// 검증 가능한 셔플 유틸리티
// - 같은 시드 문자열 + 같은 입력 배열이면 언제 어디서 실행해도 같은 결과가 나온다.
// - 알고리즘: xmur3(시드 문자열 → 32비트 정수) → mulberry32(의사난수) → Fisher-Yates 셔플

/** 문자열을 32비트 시드 정수로 바꾸는 해시 (xmur3) */
export function xmur3(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return function () {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^= h >>> 16) >>> 0;
  };
}

/** mulberry32: 32비트 시드 → [0, 1) 난수 생성기 */
export function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function rngFromSeed(seed) {
  return mulberry32(xmur3(String(seed))());
}

/** Fisher-Yates (원본 배열은 건드리지 않음) */
export function seededShuffle(list, rng) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** 라운드 셔플: 입력 명단을 시드로 섞는다 */
export function shuffleWithSeed(list, seed) {
  return seededShuffle(list, rngFromSeed(seed));
}

/**
 * 최종 랜덤 배분: 같은 난수열로 (1) 선수 목록을 섞고 (2) 빈 자리 목록을 섞은 뒤
 * i번째 선수를 i번째 자리에 배정한다. 자리 수 ≥ 선수 수이고 자리 하나에 한 명만 들어가므로 정원을 넘지 않는다.
 * @param {string[]} players  유찰 선수 pid 목록
 * @param {number[]} slots    빈 자리마다 팀 번호 하나씩 (예: [0,0,2,3])
 */
export function assignWithSeed(players, slots, seed) {
  const rng = rngFromSeed(seed);
  const p = seededShuffle(players, rng);
  const s = seededShuffle(slots, rng);
  return p.map((pid, i) => ({ pid, team: s[i] }));
}

export async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(str)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 128비트 랜덤 시드 (hex 32자) */
export function generateSeed() {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

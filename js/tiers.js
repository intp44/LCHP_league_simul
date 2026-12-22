// 📋 티어표 탭: 누구나 볼 수 있고, 수정은 관리자 비밀번호(관리 탭과 같은 것)로 잠금 해제한 뒤에만.
// 저장 위치: tiers = { lanes: { top: [[1티어 이름...], [2티어...], ...], jg, mid, adc, sup }, updatedAt }
import * as fb from './firebase.js';
import { esc, toast } from './model.js';

const LANES = [
  ['top', '탑'],
  ['jg', '정글'],
  ['mid', '미드'],
  ['adc', '원딜'],
  ['sup', '서폿'],
];
const LS = 'admin-ok'; // 관리 탭과 잠금 해제 상태를 같이 씀
const MAX_TIERS = 6;
const arrOf = (v) => (v == null ? [] : Array.isArray(v) ? v : Object.keys(v).sort((a, b) => a - b).map((k) => v[k]));
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/** 엑셀에서 복사한 표(탭으로 구분) → 라인별 티어. 첫 줄 헤더(탑 정글…)는 있어도 없어도 됨, '---' 로 티어 구분 */
export function parseSheet(text) {
  let rows = String(text || '')
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.split('\t'));
  // 맨 앞에 행 번호 칸이 붙어 있으면(5, 6, 7 …) 떼어냄
  if (rows.filter((r) => r.length > 1).every((r) => /^\s*\d*\s*$/.test(r[0]))) rows = rows.map((r) => r.slice(1));
  const head = rows[0]?.map(clean) || [];
  const names = LANES.map(([, n]) => n);
  const hasHead = head.some((h) => names.includes(h));
  const order = hasHead ? head.map((h) => LANES.findIndex(([, n]) => n === h)) : LANES.map((_, i) => i);
  if (hasHead) rows = rows.slice(1);
  const lanes = Object.fromEntries(LANES.map(([k]) => [k, [[]]]));
  for (const r of rows)
    r.forEach((cell, c) => {
      const li = order[c];
      if (li == null || li < 0) return;
      const tiers = lanes[LANES[li][0]];
      const v = clean(cell);
      if (!v) return;
      if (/^-{2,}$/.test(v)) tiers.push([]);
      else tiers[tiers.length - 1].push(v);
    });
  for (const k in lanes) while (lanes[k].length > 1 && !lanes[k][lanes[k].length - 1].length) lanes[k].pop();
  return lanes;
}

export function createTiers(session, root) {
  const { db, uid } = session;
  let data = null;
  let loaded = false;
  let unlocked = false;
  let editing = false;
  let focus = ''; // 이름을 누르면 그 사람이 있는 칸을 모두 강조
  try {
    unlocked = localStorage.getItem(LS) === uid;
  } catch {}

  let retried = false;
  const sub = () =>
    fb.onValue(
      fb.ref(db, 'tiers'),
      (snap) => {
        data = snap.val();
        loaded = true;
        if (!editing) render();
      },
      (err) => {
        if (!retried) {
          retried = true;
          setTimeout(sub, 1500);
          return;
        }
        root.innerHTML = `<section class="card error-card"><h2>티어표를 읽을 수 없습니다</h2><p>새로고침해 보세요.</p><p class="muted small">${esc(err.message)}</p></section>`;
      }
    );
  sub();

  const lanesOf = () => {
    const L = data?.lanes || {};
    return Object.fromEntries(LANES.map(([k]) => [k, arrOf(L[k]).map((t) => arrOf(t).map(clean).filter(Boolean))]));
  };

  function render() {
    if (!loaded) return (root.innerHTML = '<div class="center-msg">티어표 불러오는 중…</div>');
    const L = lanesOf();
    const nT = Math.max(1, ...LANES.map(([k]) => L[k].length));
    const when = data?.updatedAt ? new Date(data.updatedAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    const empty = !LANES.some(([k]) => L[k].some((t) => t.length));

    const head = `<div class="data-head"><h1>📋 <span class="grad">티어표</span></h1>
      <p class="muted">라인별 실력 등급 · 이름을 누르면 그 사람이 있는 칸이 모두 표시됩니다${when ? ` · 마지막 수정 ${when}` : ''}
      ${unlocked ? `<button class="btn sm ${editing ? 'primary' : ''}" data-edit>${editing ? '✕ 편집 닫기' : '✏️ 수정'}</button>` : `<button class="btn ghost sm" data-unlock-open>🔒 수정</button>`}</p></div>`;

    if (editing) return (root.innerHTML = `<section class="data-wrap tiers">${head}${editor(L, nT)}</section>`);

    const unlockBox = `<form class="card tier-unlock hidden" data-unlock>
        <label>관리자 비밀번호 <input type="password" name="pw" autocomplete="current-password" required /></label>
        <button class="btn primary sm" type="submit">잠금 해제</button>
        <span class="muted small">관리 탭과 같은 비밀번호예요</span></form>`;

    const chip = (n) => `<button type="button" class="tier-name ${focus && focus === n ? 'on' : ''}" data-focus="${esc(n)}">${esc(n)}</button>`;
    const grid = `<div class="tier-grid" style="--lanes:${LANES.length}">
        <div class="tg-corner"></div>
        ${LANES.map(([, n]) => `<div class="tg-lane">${n}</div>`).join('')}
        ${Array.from({ length: nT }, (_, t) => `
          <div class="tg-tier t${Math.min(t + 1, 4)}"><b>${t + 1}</b><span>티어</span></div>
          ${LANES.map(([k, n], li) => {
            const names = L[k][t] || [];
            return `<div class="tg-cell t${Math.min(t + 1, 4)} ${focus && names.includes(focus) ? 'hit' : ''} ${names.length ? '' : 'empty'}" style="--o:${li * 10 + t}" data-lane="${n}">
              <span class="tg-cell-lane">${n} ${t + 1}티어</span>
              ${names.length ? names.map(chip).join('') : '<span class="tg-empty">—</span>'}</div>`;
          }).join('')}`).join('')}
      </div>`;

    // 이름을 눌렀을 때: 그 사람의 라인별 티어 요약
    let summary = '';
    if (focus) {
      const rows = LANES.map(([k, n]) => {
        const t = L[k].findIndex((x) => x.includes(focus));
        return t >= 0 ? `<span class="tier-pill t${Math.min(t + 1, 4)}">${n} <b>${t + 1}티어</b></span>` : '';
      }).filter(Boolean);
      summary = `<section class="card tier-focus"><b>${esc(focus)}</b> ${rows.join('') || '<span class="muted">표에 없음</span>'}
        <button class="btn ghost sm" data-focus="">✕</button></section>`;
    }

    root.innerHTML = `<section class="data-wrap tiers">${head}${unlocked ? '' : unlockBox}${summary}
      ${empty ? `<section class="card empty-card"><h2>아직 티어표가 없어요</h2><p class="muted">관리자가 🔒 수정 → 비밀번호 입력 후 엑셀 표를 붙여넣으면 바로 만들어집니다.</p></section>` : `<section class="card tier-card">${grid}</section>`}
    </section>`;
  }

  function editor(L, nT) {
    const n = Math.min(MAX_TIERS, Math.max(nT, 3));
    return `<section class="card tier-edit">
      <div class="card-head"><h2>✏️ 티어표 수정</h2><span class="muted small">칸마다 한 줄에 한 명 (쉼표로 써도 돼요)</span></div>
      <details class="tier-paste" ${LANES.some(([k]) => L[k].some((t) => t.length)) ? '' : 'open'}>
        <summary>📋 엑셀에서 통째로 붙여넣기</summary>
        <p class="muted small">엑셀에서 <b>탑·정글·미드·원딜·서폿</b> 머리줄부터 표 전체를 복사해 붙여넣으세요. 각 열에서 <code>---</code> 아래부터 다음 티어로 나눕니다.</p>
        <textarea data-paste rows="8" placeholder="탑&#9;정글&#9;미드&#9;원딜&#9;서폿&#10;동해&#9;외도&#9;외도&#9;민규&#9;슈크램&#10;…"></textarea>
        <button class="btn sm" type="button" data-paste-apply>아래 칸에 채우기</button>
      </details>
      <div class="tier-edit-grid" style="--lanes:${LANES.length}">
        <div></div>${LANES.map(([, nm]) => `<div class="tg-lane">${nm}</div>`).join('')}
        ${Array.from({ length: n }, (_, t) => `<div class="tg-tier t${Math.min(t + 1, 4)}"><b>${t + 1}</b><span>티어</span></div>
          ${LANES.map(([k]) => `<textarea data-cell="${k}:${t}" rows="5">${esc((L[k][t] || []).join('\n'))}</textarea>`).join('')}`).join('')}
      </div>
      <div class="tier-edit-actions">
        <button class="btn primary" type="button" data-save>💾 저장</button>
        <button class="btn ghost" type="button" data-edit>취소</button>
        <span class="muted small">빈 티어 줄은 저장할 때 자동으로 빠집니다</span>
      </div></section>`;
  }

  function readEditor() {
    const lanes = {};
    for (const [k] of LANES) {
      const tiers = [];
      for (let t = 0; t < MAX_TIERS; t++) {
        const ta = root.querySelector(`[data-cell="${k}:${t}"]`);
        if (!ta) break;
        tiers.push(ta.value.split(/[\n,]/).map(clean).filter(Boolean));
      }
      while (tiers.length && !tiers[tiers.length - 1].length) tiers.pop();
      // Firebase 는 빈 배열을 저장하지 않으므로 중간의 빈 티어는 자리표시로 남김
      lanes[k] = tiers.map((x) => (x.length ? x : ['']));
    }
    return lanes;
  }

  function lock(msg) {
    unlocked = false;
    editing = false;
    try {
      localStorage.removeItem(LS);
    } catch {}
    render();
    if (msg) toast(msg, 'error');
  }

  root.addEventListener('click', async (e) => {
    const f = e.target.closest('[data-focus]');
    if (f) {
      focus = focus === f.dataset.focus ? '' : f.dataset.focus;
      return render();
    }
    if (e.target.closest('[data-unlock-open]')) {
      const box = root.querySelector('[data-unlock]');
      box?.classList.toggle('hidden');
      box?.querySelector('input')?.focus();
      return;
    }
    if (e.target.closest('[data-edit]')) {
      editing = !editing;
      return render();
    }
    if (e.target.closest('[data-paste-apply]')) {
      const P = parseSheet(root.querySelector('[data-paste]').value);
      const nT = Math.min(MAX_TIERS, Math.max(3, ...LANES.map(([k]) => P[k].length)));
      root.querySelector('.tier-edit').outerHTML = editor(P, nT);
      toast('붙여넣은 표를 칸에 채웠어요. 확인 후 저장을 누르세요');
      return;
    }
    if (e.target.closest('[data-save]')) {
      try {
        await fb.set(fb.ref(db, 'tiers'), { lanes: readEditor(), updatedAt: fb.serverTimestamp() });
        editing = false;
        toast('티어표를 저장했습니다');
        render();
      } catch (err) {
        if (/permission/i.test(err.message)) lock('수정 권한이 없습니다. 비밀번호를 다시 입력해 주세요.');
        else toast('저장 실패: ' + err.message, 'error');
      }
    }
  });
  root.addEventListener('submit', async (e) => {
    if (!e.target.matches('[data-unlock]')) return;
    e.preventDefault();
    try {
      await fb.set(fb.ref(db, 'adminProof/' + uid), e.target.pw.value);
      unlocked = true;
      try {
        localStorage.setItem(LS, uid);
      } catch {}
      toast('수정 모드가 열렸습니다');
      editing = true;
      render();
    } catch {
      toast('비밀번호가 맞지 않습니다', 'error');
    }
  });

  return { render };
}

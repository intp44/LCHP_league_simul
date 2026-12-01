// 경기 결과(내전 본 경기) 기록: 진행자가 팀을 눌러 한 경기씩 입력, 나머지는 읽기 전용으로 본다.
// 형식(스위스룰/토너먼트)·판 수·스코어는 매번 달라서 "누가 누구와 몇 대 몇, 결승인지"만 기록한다.
// 부전승은 입력하지 않는다(통계에서 제외).
import { TEAM_COLORS, esc, activeTeamIdx, teamName } from './model.js';

/** S.matches({id: {...}}) → 입력 순서대로 배열 */
export function matchList(matches) {
  return Object.entries(matches || {})
    .map(([id, m]) => ({ id, ...m }))
    .filter((m) => typeof m.a === 'number' && typeof m.b === 'number')
    .sort((x, y) => (x.at || 0) - (y.at || 0) || x.id.localeCompare(y.id));
}
export const matchWinner = (m) => (m.sa > m.sb ? m.a : m.sb > m.sa ? m.b : null);

/** 팀별 경기 전적 (결승 포함) — 승 → 세트 득실 → 세트 득점 순 */
export function standings(teamIdx, list) {
  const rows = new Map(teamIdx.map((i) => [i, { i, w: 0, l: 0, gf: 0, ga: 0 }]));
  for (const m of list) {
    const A = rows.get(m.a);
    const B = rows.get(m.b);
    if (!A || !B) continue;
    A.gf += m.sa; A.ga += m.sb;
    B.gf += m.sb; B.ga += m.sa;
    const w = matchWinner(m);
    if (w === m.a) (A.w++, B.l++);
    else if (w === m.b) (B.w++, A.l++);
  }
  return [...rows.values()].sort((x, y) => y.w - x.w || (y.gf - y.ga) - (x.gf - x.ga) || y.gf - x.gf || x.l - y.l);
}

/**
 * 경기 결과 카드. el 에 그리고, editable 이면 팀을 눌러 입력 폼을 연다.
 * api: { save({a,b,sa,sb,final}), del(id) } — 진행자 화면에서만 넘긴다 (Promise 반환)
 */
export function mountMatches(el, { editable = () => false, api = () => null } = {}) {
  let open = null; // 입력 폼을 연 팀 번호
  let sig = '';
  let S = null;

  function render(state, force = false) {
    S = state;
    const can = editable();
    const show = S && S.phase === 'done';
    const list = show ? matchList(S.matches) : [];
    const s = JSON.stringify([show, can, open, S?.matches || null, S?.winner, S && activeTeamIdx(S).map((i) => [S.teams[i].name, S.teams[i].captain])]);
    if (!force && s === sig) return;
    sig = s;
    el.classList.toggle('hidden', !show || (!can && !list.length));
    if (!show) return (el.innerHTML = '');

    const idx = activeTeamIdx(S);
    const name = (i) => esc(teamName(S, i));
    const chip = (i, extra = '') => `<span class="mt-team" style="--tc:${TEAM_COLORS[i]}">${name(i)}</span>${extra}`;
    const table = standings(idx, list.filter((m) => !m.final));
    const fin = list.filter((m) => m.final);
    const hasFinal = fin.length > 0;

    const pickRow = can
      ? `<div class="mt-pick"><span class="muted small">팀을 누르면 그 팀 경기를 입력합니다</span>
          ${idx.map((i) => `<button type="button" class="mt-teambtn ${open === i ? 'on' : ''}" data-mt-open="${i}" style="--tc:${TEAM_COLORS[i]}">${name(i)}<small>${esc(S.teams[i].captain || '')}</small></button>`).join('')}</div>`
      : '';

    const form =
      can && open != null
        ? `<form class="mt-form" data-mt-form>
            <span class="mt-vs">${chip(open)}</span>
            <input type="number" name="sa" min="0" max="9" value="1" required aria-label="${name(open)} 점수" />
            <span class="mt-colon">:</span>
            <input type="number" name="sb" min="0" max="9" value="0" required aria-label="상대 점수" />
            <select name="b" required>
              <option value="">상대 팀</option>
              ${idx.filter((i) => i !== open).map((i) => `<option value="${i}">${name(i)} (${esc(S.teams[i].captain || '')})</option>`).join('')}
            </select>
            <label class="chk mt-final"><input type="checkbox" name="final" /> 🏆 결승</label>
            <button class="btn primary sm" type="submit">저장</button>
            <button class="btn ghost sm" type="button" data-mt-close>취소</button>
            <p class="muted small mt-hint">점수는 세트 스코어(예: 2:1, 단판이면 1:0). 부전승은 입력하지 마세요. 결승을 저장하면 우승 팀이 자동으로 정해집니다.</p>
          </form>`
        : '';

    const row = (m) => {
      const w = matchWinner(m);
      return `<li class="${m.final ? 'final' : ''}">
        <span class="mt-tag ${m.final ? '' : 'none'}">${m.final ? '결승' : ''}</span>
        <span class="mt-side ${w === m.a ? 'win' : ''}">${chip(m.a)}</span>
        <span class="mt-score"><b class="${w === m.a ? 'win' : ''}">${m.sa}</b> : <b class="${w === m.b ? 'win' : ''}">${m.sb}</b></span>
        <span class="mt-side ${w === m.b ? 'win' : ''}">${chip(m.b)}</span>
        ${can ? `<button type="button" class="btn sm ghost mt-del" data-mt-del="${esc(m.id)}" title="이 경기 기록 삭제">✕</button>` : ''}
      </li>`;
    };

    const champion = typeof S.winner === 'number' ? S.winner : null;
    el.innerHTML = `
      <div class="card-head"><h2>⚔️ 경기 결과</h2>${champion != null ? `<span class="mt-champ">🏆 우승 ${chip(champion)} <small>${esc(S.teams[champion]?.captain || '')}</small></span>` : ''}</div>
      ${pickRow}${form}
      ${
        list.length
          ? `<div class="mt-body">
          <table class="dtable mt-table"><thead><tr><th>#</th><th>팀</th><th>승</th><th>패</th><th title="세트 득실">득실</th></tr></thead>
            <tbody>${table
              .map((r, k) => `<tr class="${r.i === champion ? 'champ' : ''}"><td class="muted">${k + 1}</td><td>${chip(r.i)} <small class="muted">${esc(S.teams[r.i].captain || '')}</small></td><td>${r.w}</td><td>${r.l}</td><td>${r.gf - r.ga > 0 ? '+' : ''}${r.gf - r.ga}</td></tr>`)
              .join('')}</tbody></table>
          <ul class="mt-list">${[...list.filter((m) => !m.final), ...fin].map(row).join('')}</ul>
          <p class="muted small">순위표는 결승 전 경기 기준 · 승 → 세트 득실 순</p>
        </div>`
          : can
            ? '<p class="muted small">아직 입력한 경기가 없습니다.</p>'
            : ''
      }`;
  }

  el.addEventListener('click', async (e) => {
    if (!editable()) return;
    const o = e.target.closest('[data-mt-open]');
    if (o) {
      const i = Number(o.dataset.mtOpen);
      open = open === i ? null : i;
      render(S, true);
      el.querySelector('[data-mt-form] select')?.focus();
      return;
    }
    if (e.target.closest('[data-mt-close]')) {
      open = null;
      render(S, true);
      return;
    }
    const d = e.target.closest('[data-mt-del]');
    if (d && confirm('이 경기 기록을 지울까요?')) await api()?.del(d.dataset.mtDel);
  });
  el.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const b = f.get('b');
    const sa = Number(f.get('sa'));
    const sb = Number(f.get('sb'));
    if (b === '' || b == null) return alert('상대 팀을 고르세요');
    if (!Number.isInteger(sa) || !Number.isInteger(sb) || sa < 0 || sb < 0) return alert('점수는 0 이상의 정수로 입력하세요');
    if (sa === sb) return alert('무승부는 기록할 수 없습니다 (이긴 팀 점수가 더 커야 해요)');
    const ok = await api()?.save({ a: open, b: Number(b), sa, sb, final: !!f.get('final') });
    if (ok) {
      open = null;
      render(S, true);
    }
  });

  return { render };
}

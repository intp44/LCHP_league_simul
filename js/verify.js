// 검증 패널: 공개된 시드로 (1) 사전 공개 해시 일치 (2) 셔플 결과 일치 를 누구나 확인
import { sha256Hex, shuffleWithSeed, assignWithSeed } from './shuffle.js';
import { esc, playerName, teamName, TEAM_COLORS } from './model.js';

const ROUND_LABEL = { r1: '1라운드 셔플', r2: '2라운드 셔플', r3: '최종 랜덤 배분' };

export function createVerify(ctx, root) {
  let tab = null;
  let lastSig = '';

  function render(S) {
    const keys = ['r1', 'r2', 'r3'].filter((k) => S.shuffle[k]);
    const sig = JSON.stringify([S.shuffle, S.orders, S.results.r3, tab]);
    if (sig === lastSig) return;
    lastSig = sig;
    if (!keys.length) {
      root.innerHTML = `<div class="card-head"><h2>셔플 검증</h2></div>
        <p class="muted small">명단이 확정되면 시드의 SHA-256 해시가 먼저 공개됩니다. 시드 자체는 경매가 끝난 뒤 공개됩니다.</p>`;
      return;
    }
    if (!tab || !keys.includes(tab)) tab = keys[keys.length - 1];
    const sh = S.shuffle[tab];
    const keepSeed = root.querySelector('#vfSeed')?.dataset.tab === tab ? root.querySelector('#vfSeed').value : '';
    const seedVal = keepSeed || sh.seed || '';
    let inputDesc;
    if (tab === 'r3') {
      const counts = {};
      sh.input.slots.forEach((t) => (counts[t] = (counts[t] || 0) + 1));
      inputDesc = `<div class="vf-row"><b>유찰 선수(입력 순서)</b><span>${sh.input.players
        .map((p) => esc(playerName(S, p)))
        .join(', ')}</span></div>
        <div class="vf-row"><b>빈 자리</b><span>${Object.entries(counts)
          .map(([t, n]) => `${esc(teamName(S, Number(t)))} ${n}자리`)
          .join(', ')}</span></div>`;
    } else {
      inputDesc = `<div class="vf-row"><b>입력 명단(순서대로)</b><span>${sh.input
        .map((p) => esc(playerName(S, p)))
        .join(', ')}</span></div>`;
    }
    root.innerHTML = `
      <div class="card-head"><h2>셔플 검증</h2>
        <div class="tabs">${keys
          .map((k) => `<button class="tab ${k === tab ? 'on' : ''}" data-k="${k}">${k === 'r3' ? '랜덤배분' : k.toUpperCase()}</button>`)
          .join('')}</div></div>
      <div class="vf">
        <div class="vf-row"><b>${ROUND_LABEL[tab]} 사전 공개 해시</b><code class="hash">${esc(sh.hash)}</code></div>
        ${inputDesc}
        <div class="vf-row"><b>시드</b>
          ${sh.seed ? '<span class="ok-badge">공개됨</span>' : '<span class="muted small">경매 종료 후 공개</span>'}</div>
        <div class="row">
          <input id="vfSeed" data-tab="${tab}" placeholder="공개된 시드를 입력" value="${esc(seedVal)}" spellcheck="false" />
          <button class="btn" id="vfBtn">검증</button>
        </div>
        <div id="vfOut" class="vf-out"></div>
        <details class="small muted"><summary>알고리즘</summary>
          <p>hash = SHA-256(시드 문자열, hex). 난수 = mulberry32(xmur3(시드)). 라운드 셔플 = 입력 명단에 Fisher-Yates.
          랜덤 배분 = 같은 난수열로 유찰 선수 목록을 섞은 뒤 빈 자리 목록을 섞어서 i번째 선수 → i번째 자리. 코드는 <code>js/shuffle.js</code>.</p>
        </details>
      </div>`;
    root.querySelectorAll('.tab').forEach((b) =>
      b.addEventListener('click', () => {
        tab = b.dataset.k;
        render(ctx.state);
      })
    );
    root.querySelector('#vfBtn').addEventListener('click', () => verify(ctx.state, tab));
    root.querySelector('#vfSeed').addEventListener('keydown', (e) => e.key === 'Enter' && verify(ctx.state, tab));
  }

  async function verify(S, key) {
    const out = root.querySelector('#vfOut');
    const seed = root.querySelector('#vfSeed').value.trim();
    if (!seed) {
      out.innerHTML = '<p class="bad">시드를 입력하세요</p>';
      return;
    }
    const sh = S.shuffle[key];
    const hash = await sha256Hex(seed);
    const hashOk = hash === sh.hash;
    let orderOk;
    let detail = '';
    if (key === 'r3') {
      const computed = assignWithSeed(sh.input.players, sh.input.slots, seed);
      const done = Object.keys(S.results.r3).length > 0;
      orderOk = done && computed.every(({ pid, team }) => S.results.r3[pid]?.team === team);
      detail = computed
        .map(
          ({ pid, team }) =>
            `<li>${esc(playerName(S, pid))} → ${team == null ? '<span class="noslot">자리 없음</span>' : `<span class="team-chip sm" style="--tc:${TEAM_COLORS[team]}">${esc(teamName(S, team))}</span>`}
            ${S.results.r3[pid] ? (S.results.r3[pid].team === team ? '✅' : '❌') : ''}</li>`
        )
        .join('');
      if (!done) detail += '<li class="muted">아직 배분이 실행되지 않았습니다</li>';
    } else {
      const computed = shuffleWithSeed(sh.input, seed);
      const actual = S.orders[key];
      orderOk = JSON.stringify(computed) === JSON.stringify(actual);
      detail = computed
        .map((pid, i) => `<li>${i + 1}. ${esc(playerName(S, pid))} ${actual[i] === pid ? '✅' : '❌'}</li>`)
        .join('');
    }
    out.innerHTML = `
      <p class="${hashOk ? 'good' : 'bad'}">${hashOk ? '✅' : '❌'} 해시 ${hashOk ? '일치' : '불일치'}
        <code class="hash small">${hash}</code></p>
      <p class="${orderOk ? 'good' : 'bad'}">${orderOk ? '✅' : '❌'} ${key === 'r3' ? '배분 결과' : '셔플 순서'} ${
      orderOk ? '일치' : '불일치'
    }</p>
      <ol class="vf-list">${detail}</ol>`;
  }

  return { render };
}

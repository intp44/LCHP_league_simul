// 데이터 탭: 본선 결과 보관함(archive)을 읽어서 통계 화면을 그린다.
import * as fb from './firebase.js';
import { esc, toast } from './model.js';
import { computeStats } from './stats-calc.js';
import { buildHeadlines } from './headlines.js';
import { mountMatches } from './matches.js';

const fmt = (n, d = 0) => (n == null || Number.isNaN(n) ? '—' : Number(n).toLocaleString('ko-KR', { maximumFractionDigits: d, minimumFractionDigits: d }));
const pct = (r) => (r == null ? '—' : `${Math.round(r * 100)}%`);
const date = (t) => (t ? new Date(t).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric', weekday: 'short' }) : '—');
const mins = (ms) => (ms ? `${Math.round(ms / 60000)}분` : '—');

/** 가로 막대 (한 가지 색, 값 직접 표기) */
function barChart(rows, { label, value, suffix = '', note } = {}) {
  const max = Math.max(1, ...rows.map((r) => value(r) || 0));
  return `<div class="hbars">${rows
    .map((r) => {
      const v = value(r);
      const w = v == null ? 0 : Math.max(2, (v / max) * 100);
      return `<div class="hbar" title="${esc(label(r))}: ${fmt(v)}${suffix}${note ? ' · ' + esc(note(r)) : ''}">
        <span class="hb-label">${esc(label(r))}</span>
        <span class="hb-track"><i style="width:${w}%"></i></span>
        <span class="hb-val">${fmt(v)}${suffix}${note ? `<small>${esc(note(r))}</small>` : ''}</span></div>`;
    })
    .join('')}</div>`;
}

/** 몸값 추이 미니 그래프 */
function sparkline(hist) {
  const pts = hist.filter((h) => !h.random);
  if (pts.length < 2) return '<span class="muted small">—</span>';
  const W = 72, H = 22, max = Math.max(...pts.map((p) => p.price), 1), min = Math.min(...pts.map((p) => p.price));
  const span = Math.max(1, max - min);
  const xy = pts.map((p, i) => [(i / (pts.length - 1)) * (W - 4) + 2, H - 3 - ((p.price - min) / span) * (H - 6)]);
  const up = pts[pts.length - 1].price >= pts[0].price;
  return `<svg class="spark ${up ? 'up' : 'down'}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><title>${pts.map((p) => p.price).join(' → ')}</title>
    <polyline points="${xy.map((p) => p.join(',')).join(' ')}" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
    <circle cx="${xy[xy.length - 1][0]}" cy="${xy[xy.length - 1][1]}" r="2.5" /></svg>`;
}

const PLAYER_COLS = [
  ['name', '이름', (r) => r.name],
  ['apps', '출전', (r) => r.apps],
  ['avg', '평균가', (r) => r.avg],
  ['max', '최고', (r) => r.max],
  ['min', '최저', (r) => r.min],
  ['r1UnsoldRate', '1R 유찰률', (r) => r.r1UnsoldRate],
  ['random', '0골드', (r) => r.random],
  ['avgBids', '평균 입찰', (r) => r.avgBids],
  ['winRate', '우승률', (r) => r.winRate],
  ['matchRate', '경기 승률', (r) => r.matchRate],
];

export function createStats(session, root) {
  const { db, uid } = session;
  let archives = {};
  let openMatch = null; // 경기 입력을 열어 둔 회차
  let gameNo = new Map();
  let sortKey = 'avg';
  let sortDir = -1;
  let loaded = false;

  root.innerHTML = `<div class="center-msg">통계 불러오는 중…</div>`;
  let retried = false;
  const sub = () =>
    fb.onValue(
    fb.ref(db, 'archive'),
    (snap) => {
      archives = snap.val() || {};
      loaded = true;
      render();
    },
    (err) => {
      // 로그인 직후 잠깐 권한 오류가 나는 경우가 있어서 한 번 더 시도
      if (!retried) {
        retried = true;
        setTimeout(sub, 1500);
        return;
      }
      root.innerHTML = `<section class="card error-card"><h2>통계를 읽을 수 없습니다</h2><p>Firebase 보안 규칙에 <code>archive</code> 항목이 적용되었는지 확인하세요.</p><p class="muted small">${esc(err.message)}</p></section>`;
    }
  );
  sub();

  function render() {
    if (!loaded) return;
    const S = computeStats(archives);
    gameNo = new Map(S.games.map((g) => [g.id, g.no]));
    const o = S.overview;
    if (!o.games) {
      root.innerHTML = `<section class="data-wrap"><div class="data-head"><h1>📊 <span class="grad">경매 데이터</span></h1></div>
        <section class="card empty-card"><h2>아직 본선 기록이 없어요</h2>
        <p>방을 만들 때 <b>🏆 본선</b>을 체크하거나, 진행자 패널에서 본선으로 바꾸면 경매가 끝날 때 결과가 여기에 쌓입니다.</p>
        <p class="muted">연습으로 돌린 경매는 통계에 들어가지 않습니다.</p></section></section>`;
      return;
    }
    const players = S.players.slice().sort((a, b) => {
      const col = PLAYER_COLS.find((c) => c[0] === sortKey);
      const va = col[2](a), vb = col[2](b);
      if (typeof va === 'string') return sortDir * va.localeCompare(vb);
      return sortDir * ((va ?? -Infinity) - (vb ?? -Infinity));
    });

    root.innerHTML = `
    <section class="data-wrap">
      <div class="data-head">
        <h1>📊 <span class="grad">경매 데이터</span></h1>
        <p class="muted">본선 ${o.games}회 · 참가자 ${o.players}명 기준${o.decided < o.games ? ` · 우승 팀 입력 ${o.decided}회` : ''}${S.games.some((g) => g.scale !== 1) ? ' · <span title="판마다 시작 골드가 달라서, 가장 적게 시작한 팀을 1000골드로 맞춰 환산했습니다 (예: 500 시작 판은 ×2)">💱 금액은 1000골드 기준 환산</span>' : ''}</p>
      </div>

      ${(() => {
        const hs = buildHeadlines(archives, S);
        return hs.length
          ? `<section class="card headlines"><div class="card-head"><h2>📢 자동 속보</h2><span class="muted small">${hs[0].game}회차 기준 · 본선이 끝나면 자동으로 바뀝니다 · 기사는 📰 뉴스 탭</span></div>
            <ul class="hl-list">${hs.map((h, i) => `<li class="${i === 0 ? 'lead' : ''}"><span class="hl-ic">${h.icon}</span><span>${h.html}</span></li>`).join('')}</ul></section>`
          : '';
      })()}

      <div class="kpis">
        ${kpi('본선 경매', `${o.games}<small>회</small>`)}
        ${kpi('총 거래 골드', fmt(o.totalGold))}
        ${kpi('평균 낙찰가', fmt(o.avgPrice))}
        ${kpi('역대 최고 낙찰', o.record ? fmt(o.record.price) : '—', o.record ? `${o.record.name} → ${o.record.team}` : '')}
        ${kpi('1라운드 유찰률', pct(o.r1UnsoldRate))}
        ${kpi('매물당 평균 입찰', fmt(o.bidsPerLot, 1), `막판 1초 입찰 ${o.snipeCount}회`)}
      </div>

      <div class="data-grid">
        <section class="card span-2">
          <div class="card-head"><h2>🧑 몸값 순위</h2><span class="muted small">열 제목을 누르면 정렬 · 0골드 = 랜덤 배분</span></div>
          <div class="table-scroll"><table class="dtable sortable">
            <thead><tr><th>#</th>${PLAYER_COLS.map(([k, t]) => `<th data-sort="${k}" class="${sortKey === k ? 'on' : ''}">${t}${sortKey === k ? (sortDir < 0 ? ' ▾' : ' ▴') : ''}</th>`).join('')}<th>추이</th><th>희망 라인</th></tr></thead>
            <tbody>${players
              .map(
                (r, i) => `<tr>
                <td class="muted">${i + 1}</td><td class="strong">${esc(r.name)}</td><td>${r.apps}</td>
                <td class="num gold">${fmt(r.avg)}</td><td class="num">${fmt(r.max)}</td><td class="num">${fmt(r.min)}</td>
                <td>${pct(r.r1UnsoldRate)}</td><td>${r.random || ''}</td><td>${fmt(r.avgBids, 1)}</td>
                <td>${r.winRate == null ? '—' : `${pct(r.winRate)} <small class="muted">${r.wins}/${r.decided}</small>`}</td>
                <td>${r.matchRate == null ? '—' : `${pct(r.matchRate)} <small class="muted">${r.mw}승 ${r.ml}패</small>`}</td>
                <td>${sparkline(r.hist)}</td><td class="muted small">${esc(r.lanes.join(' '))}</td></tr>`
              )
              .join('')}</tbody></table></div>
        </section>

        <section class="card">
          <div class="card-head"><h2>💰 역대 최고 낙찰 TOP 10</h2></div>
          <ol class="rank-list">${S.topPrices
            .map((t, i) => `<li><span class="rk ${i < 3 ? 'top' + (i + 1) : ''}">${i + 1}</span><b>${esc(t.name)}</b><span class="muted small">${esc(t.team)} · ${esc(t.captain)} · ${t.game + 1}회차</span><span class="num gold">${fmt(t.price)}</span></li>`)
            .join('')}</ol>
        </section>

        <section class="card">
          <div class="card-head"><h2>🏆 돈으로 우승을 살 수 있나?</h2></div>
          ${
            S.money.decided
              ? `<div class="money">
              <div class="big-stat">${pct(S.money.richestWonRate)}<small>골드를 가장 많이 쓴 팀이 우승한 비율 (${S.money.decided}경기)</small></div>
              ${barChart(
                [
                  { l: '우승 팀', v: S.money.winnerAvgSpent },
                  { l: '나머지 팀', v: S.money.loserAvgSpent },
                ],
                { label: (r) => r.l, value: (r) => r.v, suffix: 'G' }
              )}
              <p class="muted small">팀이 경매에서 쓴 골드 평균</p>
              ${moneyMatchHtml(S.money)}</div>`
              : S.money.matchN
                ? moneyMatchHtml(S.money)
                : `<p class="muted">진행자가 경매 종료 후 <b>⚔️ 경기 결과</b>나 <b>🏆 우승 팀</b>을 입력하면 여기에 분석이 나옵니다.</p>`
          }
        </section>

        <section class="card span-2">
          <div class="card-head"><h2>👑 명장 순위</h2><span class="muted small">우승률 → 우승 횟수 → 경기 승률 → 출전 횟수 순</span></div>
          <div class="table-scroll"><table class="dtable">
            <thead><tr><th>#</th><th>팀장</th><th>출전</th><th>우승률</th><th title="경기 결과를 입력한 판 기준 (부전승 제외)">경기 승률</th><th>평균 지출</th><th>평균 남긴 골드</th><th title="입찰에 참여한 매물에서 평균 몇 번 불렀나">매물당 입찰</th><th title="매물마다 첫 입찰을 건 비율">첫 입찰률</th><th title="입찰에 참여한 매물 중 실제로 가져간 비율">입찰 성공률</th><th>최고가 영입</th><th>0골드 영입</th></tr></thead>
            <tbody>${S.captains
              .map(
                (c, i) => `<tr><td><span class="rk-badge ${i < 3 && c.wins > 0 ? 'top' + (i + 1) : ''}">${i < 3 && c.wins > 0 ? ['🥇', '🥈', '🥉'][i] : i + 1}</span></td><td class="strong">${esc(c.name)}</td><td>${c.apps}</td>
                <td>${c.winRate == null ? '—' : `${pct(c.winRate)} <small class="muted">${c.wins}/${c.decided}</small>`}</td>
                <td>${c.matchRate == null ? '—' : `${pct(c.matchRate)} <small class="muted">${c.mw}승 ${c.ml}패${c.finals ? ` · 결승 ${c.finals}` : ''}</small>`}</td>
                <td class="num gold">${fmt(c.avgSpent)}</td><td class="num">${fmt(c.avgLeft)}</td><td>${fmt(c.bidsPerLot, 1)}</td>
                <td>${pct(c.firstBidRate)}</td><td>${pct(c.bidWinRate)}</td>
                <td>${c.top ? `${esc(c.top.name)} <span class="num gold">${fmt(c.top.price)}</span>` : '—'}</td><td>${c.randomGot || ''}</td></tr>`
              )
              .join('')}</tbody></table></div>
        </section>

        <section class="card">
          <div class="card-head"><h2>🔀 순서 효과</h2><span class="muted small">1라운드 셔플 위치별 평균 낙찰가</span></div>
          ${
            S.order.thirds.some((t) => t.n)
              ? `${barChart(S.order.thirds, { label: (r) => r.label, value: (r) => r.avg, note: (r) => `${r.n}건` })}
          <details class="more"><summary>순번별 자세히</summary>
            ${barChart(S.order.positions.filter((p) => p.n), { label: (r) => `${r.pos}번`, value: (r) => r.avg, note: (r) => `${r.n}건` })}
          </details>`
              : '<p class="muted">셔플 순서가 기록된 본선 경매가 쌓이면 표시됩니다. (사진으로 넣은 판은 순서 정보가 없어요)</p>'
          }
          <p class="muted small">앞에 나오면 비싸게 팔리는지, 골드가 바닥나는 후반에 싸지는지 보여줍니다.</p>
        </section>

        <section class="card">
          <div class="card-head"><h2>🗺 희망 라인별 시세</h2><span class="muted small">메모의 희망 라인 기준</span></div>
          ${S.lanes.length ? barChart(S.lanes, { label: (r) => r.lane, value: (r) => r.avg, note: (r) => `${r.n}명` }) : '<p class="muted">메모에 희망 라인이 적힌 낙찰 기록이 아직 없습니다.</p>'}
        </section>

        <section class="card">
          <div class="card-head"><h2>⚔️ 입찰 전쟁 TOP 5</h2><span class="muted small">입찰이 가장 많이 오간 매물</span></div>
          <ol class="rank-list">${S.wars
            .map((w, i) => `<li><span class="rk">${i + 1}</span><b>${esc(w.name)}</b><span class="muted small">${w.teams}팀 경쟁 · ${w.game + 1}회차${w.status === 'sold' ? ` · ${esc(w.team)}` : ''}</span><span class="num">${w.bids}회 <small class="gold">${w.status === 'sold' ? fmt(w.price) : '유찰'}</small></span></li>`)
            .join('') || '<li class="muted">기록 없음</li>'}</ol>
        </section>

        <section class="card">
          <div class="card-head"><h2>⏱ 막판 스나이핑</h2><span class="muted small">마감 1초 안에 불러서 그대로 낙찰</span></div>
          <ol class="rank-list">${S.snipes
            .map((w, i) => `<li><span class="rk">${i + 1}</span><b>${esc(w.captain)}</b><span class="muted small">→ ${esc(w.name)} · ${w.game + 1}회차</span><span class="num">${(w.rem / 1000).toFixed(2)}초 전 <small class="gold">${fmt(w.amount)}</small></span></li>`)
            .join('') || '<li class="muted">아직 없음</li>'}</ol>
        </section>

        <section class="card">
          <div class="card-head"><h2>🤝 케미 (자주 엮인 조합)</h2><span class="muted small">2번 이상 같은 팀</span></div>
          <ol class="rank-list">${S.pairs
            .map((p, i) => `<li><span class="rk">${i + 1}</span><b>${esc(p.captain)}</b><span class="muted small">👑 + ${esc(p.player)}</span><span class="num">${p.n}회</span></li>`)
            .join('') || '<li class="muted">아직 반복된 조합이 없습니다</li>'}</ol>
        </section>

        <section class="card span-2">
          <div class="card-head"><h2>📅 회차 기록</h2><span class="muted small">우승 팀은 그 경매의 진행자 브라우저에서만 바꿀 수 있습니다</span></div>
          <div class="table-scroll"><table class="dtable">
            <thead><tr><th>회차</th><th>날짜</th><th>우승</th><th title="입력된 경기 수 (부전승 제외)">경기</th><th>총 거래</th><th>평균가</th><th>최고가 매물</th><th>1R 유찰</th><th>0골드</th><th>입찰 수</th><th>경매 시간</th><th></th></tr></thead>
            <tbody>${S.games
              .slice()
              .reverse()
              .map((g) => {
                const mine = g.hostUid === uid;
                const win = mine
                  ? `<select data-winner="${esc(g.id)}"><option value="">미정</option>${g.teams
                      .map((t) => `<option value="${t.i}" ${g.winner === t.i ? 'selected' : ''}>${esc(t.name)} (${esc(t.captain)})</option>`)
                      .join('')}</select>`
                  : g.winnerName
                    ? `🏆 ${esc(g.winnerName)}`
                    : '<span class="muted">미정</span>';
                return `<tr><td class="strong">${g.no}회차${g.scale !== 1 ? ` <span class="tag-manual" title="이 판의 금액은 ×${+g.scale.toFixed(2)} 환산해서 보여줍니다 (실제 금액 = 표시 ÷ ${+g.scale.toFixed(2)})">×${+g.scale.toFixed(2)}</span>` : ''}</td><td>${g.manual ? `${g.endedAt ? date(g.endedAt) : ''} <span class="tag-manual" title="사진으로 옮겨 넣은 기록: 입찰 과정·셔플 순서·유찰 정보 없음">사진 기록</span>` : date(g.endedAt)}</td><td>${win}</td><td>${g.matches || '<span class="muted">—</span>'}</td>
                  <td class="num">${fmt(g.total)}</td><td class="num">${fmt(g.avg)}</td>
                  <td>${g.top ? `${esc(g.top.name)} <span class="num gold">${fmt(g.top.price)}</span>` : '—'}</td>
                  <td>${g.manual ? '—' : g.unsold}</td><td>${g.random}</td><td>${g.manual ? '—' : g.bids}</td><td>${g.manual ? '—' : mins(g.dur)}</td>
                  <td class="nowrap">${mine ? `<button class="btn sm ${openMatch === g.id ? 'primary' : ''}" data-open-matches="${esc(g.id)}" title="이 회차 경기 결과 입력">⚔️ 경기</button> <button class="btn sm ghost" data-del-archive="${esc(g.id)}" title="이 회차를 통계에서 뺍니다">빼기</button>` : ''}</td></tr>`;
              })
              .join('')}</tbody></table></div>
          ${openMatch && archives[openMatch] ? `<div class="arc-matches card matches-card" id="arcMatches"></div>` : ''}
        </section>
      </div>
    </section>`;
    mountArcMatches();
  }

  // ---------- 회차 기록에서 경기 결과 입력 (그 회차 진행자 브라우저만) ----------
  function arcState(a) {
    const teams = [];
    for (const t of arrOf(a.teams)) teams[t.i] = { name: t.name, captain: t.captain, active: true };
    for (let i = 0; i < teams.length; i++) if (!teams[i]) teams[i] = { active: false };
    const matches = {};
    arrOf(a.matches).forEach((m, k) => (matches['m' + k] = { ...m, at: k }));
    return { phase: 'done', teams, matches, winner: typeof a.winner === 'number' ? a.winner : null };
  }
  function mountArcMatches() {
    const el = root.querySelector('#arcMatches');
    if (!el) return;
    const id = openMatch;
    const a = archives[id];
    const list = () => arrOf(archives[id]?.matches).map((m) => ({ a: m.a, b: m.b, sa: m.sa, sb: m.sb, final: !!m.final }));
    const api = {
      async save(m) {
        const next = [...list(), { a: m.a, b: m.b, sa: m.sa, sb: m.sb, final: !!m.final }];
        const upd = { matches: next };
        if (m.final) upd.winner = m.sa > m.sb ? m.a : m.b;
        try {
          await fb.update(fb.ref(db, 'archive/' + id), upd);
          toast(m.final ? '🏆 결승 결과와 우승 팀을 저장했습니다' : '경기 결과를 저장했습니다');
          return true;
        } catch (err) {
          toast('저장 실패: ' + err.message, 'error');
          return false;
        }
      },
      async del(mid) {
        const k = Number(String(mid).slice(1));
        const cur = list();
        const gone = cur[k];
        if (!gone) return;
        const next = cur.filter((_, j) => j !== k);
        const upd = { matches: next.length ? next : null };
        const w = gone.sa > gone.sb ? gone.a : gone.b;
        if (gone.final && archives[id].winner === w && !next.some((x) => x.final)) upd.winner = null;
        try {
          await fb.update(fb.ref(db, 'archive/' + id), upd);
          toast('경기 기록을 지웠습니다');
        } catch (err) {
          toast('삭제 실패: ' + err.message, 'error');
        }
      },
    };
    const mv = mountMatches(el, { editable: () => true, api: () => api });
    mv.render(arcState(a), true);
    const head = el.querySelector('.card-head h2');
    if (head) head.textContent = `⚔️ ${S_games_no(id)}회차 경기 결과`;
  }
  const arrOf = (v) => (v == null ? [] : Array.isArray(v) ? v.filter((x) => x != null) : Object.values(v));
  const S_games_no = (id) => gameNo.get(id) || '';

  function moneyMatchHtml(m) {
    if (!m.matchN) return '';
    const p = m.richMatchP;
    const verdict =
      m.matchN < 10
        ? '아직 경기 수가 적어서 우연과 구분하기 어려워요 (10경기 이상부터 참고)'
        : p < 0.05
          ? '동전 던지기로는 잘 안 나오는 쏠림 — 돈이 실제로 영향을 주는 듯'
          : '동전 던지기로도 충분히 나올 수 있는 수준';
    return `<div class="money-match">
      <div class="mid-stat"><b>${pct(m.richMatchRate)}</b> <span>경기 단위로 보면, 골드를 더 쓴 팀이 이긴 비율 <small class="muted">(${m.richMatchWins}/${m.matchN}경기)</small></span></div>
      <p class="muted small">반반이라고 가정했을 때 이만큼 쏠릴 확률 p = ${p == null ? '—' : p.toFixed(2)} · ${verdict}</p></div>`;
  }

  function kpi(label, value, sub = '') {
    return `<div class="kpi card"><div class="kpi-label">${label}</div><div class="kpi-value">${value}</div>${sub ? `<div class="kpi-sub muted small">${esc(sub)}</div>` : ''}</div>`;
  }

  root.addEventListener('click', (e) => {
    const th = e.target.closest('th[data-sort]');
    if (th) {
      const k = th.dataset.sort;
      if (sortKey === k) sortDir = -sortDir;
      else (sortKey = k), (sortDir = k === 'name' ? 1 : -1);
      render();
      return;
    }
    const om = e.target.closest('[data-open-matches]');
    if (om) {
      openMatch = openMatch === om.dataset.openMatches ? null : om.dataset.openMatches;
      render();
      if (openMatch) root.querySelector('#arcMatches')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    const del = e.target.closest('[data-del-archive]');
    if (del && confirm('이 회차를 통계에서 뺄까요? (되돌릴 수 없습니다)')) {
      fb.remove(fb.ref(db, 'archive/' + del.dataset.delArchive)).catch((err) => toast('실패: ' + err.message, 'error'));
    }
  });
  root.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-winner]');
    if (!sel) return;
    const v = sel.value === '' ? null : Number(sel.value);
    fb.set(fb.ref(db, `archive/${sel.dataset.winner}/winner`), v)
      .then(() => toast(v === null ? '우승 팀을 미정으로 바꿨습니다' : '우승 팀을 저장했습니다'))
      .catch((err) => toast('저장 실패: ' + err.message, 'error'));
  });

  return { render };
}

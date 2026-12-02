// 개인 데이터 탭: 경기 결과 기준 사람별 전적, 두 사람 비교(같은 팀 / 맞대결), 재미있는 랭킹
import * as fb from './firebase.js';
import { esc } from './model.js';
import { computePeople } from './people-calc.js';

const pct = (r) => (r == null ? '—' : `${Math.round(r * 100)}%`);
const fmt = (n) => (n == null || Number.isNaN(n) ? '—' : Math.round(n).toLocaleString('ko-KR'));
const wl = (w, l) => `${w}승 ${l}패`;
const LS = 'people-pick';

export function createPeople(session, root) {
  let archives = {};
  let loaded = false;
  let pick = { a: '', b: '' };
  try {
    pick = { ...pick, ...JSON.parse(localStorage.getItem(LS) || '{}') };
  } catch {}
  const save = () => {
    try {
      localStorage.setItem(LS, JSON.stringify(pick));
    } catch {}
  };

  root.innerHTML = `<div class="center-msg">개인 데이터 불러오는 중…</div>`;
  const sub = () =>
    fb.onValue(
      fb.ref(session.db, 'archive'),
      (snap) => {
        archives = snap.val() || {};
        loaded = true;
        render();
      },
      (err) => {
        // 로그인 직후 잠깐 권한 오류가 나는 경우가 있어서 한 번 더 시도
        if (!sub.retried) {
          sub.retried = true;
          return setTimeout(sub, 1500);
        }
        root.innerHTML = `<section class="card error-card"><h2>데이터를 읽을 수 없습니다</h2><p>새로고침해 보세요.</p><p class="muted small">${esc(err.message)}</p></section>`;
      }
    );
  sub();

  function render() {
    if (!loaded) return;
    const D = computePeople(archives);
    if (!D.matches.length) {
      root.innerHTML = `<section class="data-wrap"><div class="data-head"><h1>👤 <span class="grad">개인 데이터</span></h1></div>
        <section class="card empty-card"><h2>아직 경기 결과가 없어요</h2>
        <p>경매가 끝난 뒤 진행자 화면의 <b>⚔️ 경기 결과</b>에서 경기를 입력하면 사람별 전적이 여기에 쌓입니다.</p></section></section>`;
      return;
    }
    const names = D.people.filter((p) => p.n).map((p) => p.name);
    if (!names.includes(pick.a)) pick.a = D.people.slice().sort((x, y) => y.n - x.n)[0].name;
    if (pick.b === pick.a || (pick.b && !names.includes(pick.b))) pick.b = '';
    const A = D.byName.get(pick.a);
    const B = pick.b ? D.byName.get(pick.b) : null;
    const opt = (sel, except, empty) =>
      `${empty ? `<option value="">${empty}</option>` : ''}${names
        .filter((n) => n !== except)
        .map((n) => `<option value="${esc(n)}" ${n === sel ? 'selected' : ''}>${esc(n)}</option>`)
        .join('')}`;

    root.innerHTML = `
    <section class="data-wrap people">
      <div class="data-head">
        <h1>👤 <span class="grad">개인 데이터</span></h1>
        <p class="muted">경기 결과가 입력된 본선 ${D.matchGames}회 · ${D.matches.length}경기 기준 · 팀장도 그 팀의 한 명으로 셈 · 부전승 제외</p>
      </div>

      <section class="card pp-pick">
        <label>👤 <select data-pick="a">${opt(pick.a, '', '')}</select></label>
        <button type="button" class="btn ghost sm" data-swap title="두 사람 바꾸기" ${B ? '' : 'disabled'}>⇄</button>
        <label>비교할 사람 <select data-pick="b">${opt(pick.b, pick.a, '— 선택 —')}</select></label>
        <span class="muted small">아래 표에서 이름을 눌러도 비교할 수 있어요</span>
      </section>

      ${profile(A)}
      ${B ? compare(D, A, B) : ''}

      <div class="data-grid">
        ${mates(D, A)}
        ${foes(D, A)}
        ${history(A)}
      </div>

      <h2 class="pp-section">🏟 전체 랭킹</h2>
      <div class="data-grid">${rankings(D)}</div>
    </section>`;
  }

  function profile(A) {
    const st = A.streak;
    const k = (label, value, sub = '') =>
      `<div class="kpi card"><div class="kpi-label">${label}</div><div class="kpi-value">${value}</div>${sub ? `<div class="kpi-sub muted small">${sub}</div>` : ''}</div>`;
    return `<div class="kpis">
      ${k('경기 승률', pct(A.rate), wl(A.w, A.l))}
      ${k('우승', `${A.titles}<small>회</small>`, `출전 ${A.apps}회${A.capApps ? ` · 팀장 ${A.capApps}회` : ''}`)}
      ${k('결승 진출', `${A.finals}<small>회</small>`, A.finW + A.finL ? `결승 ${wl(A.finW, A.finL)}` : '')}
      ${k('세트 득실', `${A.sf - A.sa > 0 ? '+' : ''}${A.sf - A.sa}`, `${A.sf}세트 따고 ${A.sa}세트 내줌`)}
      ${k('최장 연승', `${st.best}<small>연승</small>`, st.now > 0 ? `지금 ${st.now}연승 중 🔥` : st.now < 0 ? `지금 ${-st.now}연패 중` : '')}
      ${k('평균 몸값 <small class="muted">1000G 기준</small>', fmt(A.avgPrice), A.prices.length ? `경매 낙찰 ${A.prices.length}회` : '팀장이거나 낙찰 기록 없음')}
    </div>`;
  }

  function compare(D, A, B) {
    const t = D.together(A.name, B.name);
    const v = D.versus(A.name, B.name);
    const games = D.matches.filter((m) => {
      const inW = (n) => m.wl.includes(n);
      const inL = (n) => m.ll.includes(n);
      return (inW(A.name) || inL(A.name)) && (inW(B.name) || inL(B.name));
    });
    const split = v.n
      ? `<div class="pp-split" title="${esc(A.name)} ${v.aw}승 · ${esc(B.name)} ${v.bw}승">
          <i class="a" style="flex:${v.aw || 0.0001}"></i><i class="b" style="flex:${v.bw || 0.0001}"></i></div>
        <div class="pp-split-legend"><span><i class="sw a"></i>${esc(A.name)} <b>${v.aw}</b></span><span><b>${v.bw}</b> ${esc(B.name)}<i class="sw b"></i></span></div>`
      : '<p class="muted">아직 맞붙은 적이 없어요</p>';
    return `<section class="card pp-compare">
      <div class="card-head"><h2>${esc(A.name)} × ${esc(B.name)}</h2></div>
      <div class="pp-cmp-grid">
        <div class="pp-cmp-box">
          <div class="kpi-label">🤝 같은 팀일 때</div>
          ${t.n ? `<div class="pp-big">${pct(t.rate)}</div><div class="muted">${wl(t.w, t.l)} <small>(${t.n}경기)</small></div>` : '<p class="muted">아직 같은 팀이 된 적이 없어요</p>'}
          <p class="muted small">비교: ${esc(A.name)} 전체 ${pct(A.rate)} · ${esc(B.name)} 전체 ${pct(B.rate)}</p>
        </div>
        <div class="pp-cmp-box">
          <div class="kpi-label">⚔️ 맞붙었을 때 <span class="muted small">(${v.n}경기)</span></div>
          ${split}
        </div>
      </div>
      ${
        games.length
          ? `<ul class="pp-log">${games
              .slice()
              .reverse()
              .map((m) => {
                const same = (m.wl.includes(A.name) && m.wl.includes(B.name)) || (m.ll.includes(A.name) && m.ll.includes(B.name));
                const aWon = m.wl.includes(A.name);
                const tag = same ? '<span class="pp-tag mate">같은 팀</span>' : '<span class="pp-tag foe">맞대결</span>';
                return `<li>${tag}<span class="muted small">${m.game}회차${m.final ? ' · 결승' : ''}</span>
                  <span>${esc(m.w)} <b class="gold">${m.ws}:${m.ls}</b> ${esc(m.l)}</span>
                  <span class="${aWon ? 'good' : 'bad'}">${esc(A.name)} ${aWon ? '승' : '패'}</span></li>`;
              })
              .join('')}</ul>`
          : ''
      }
    </section>`;
  }

  // 사람 한 명 기준 같은 팀 / 상대 전적 집계
  function relation(A, field, wonFor) {
    const m = new Map();
    for (const g of A.log)
      for (const n of g[field]) {
        const r = m.get(n) || { name: n, w: 0, l: 0 };
        wonFor(g) ? r.w++ : r.l++;
        m.set(n, r);
      }
    return [...m.values()].map((r) => ({ ...r, n: r.w + r.l, rate: r.w / (r.w + r.l) })).sort((x, y) => y.n - x.n || y.rate - x.rate || x.name.localeCompare(y.name, 'ko'));
  }
  const nameBtn = (n) => `<button type="button" class="linkish" data-pick-b="${esc(n)}">${esc(n)}</button>`;
  function relTable(rows, cols) {
    if (!rows.length) return '<p class="muted">기록 없음</p>';
    return `<div class="table-scroll"><table class="dtable"><thead><tr><th>이름</th><th>경기</th><th>전적</th><th>${cols}</th></tr></thead><tbody>${rows
      .map(
        (r) => `<tr class="${r.name === pick.b ? 'sel' : ''}"><td class="strong">${nameBtn(r.name)}</td><td>${r.n}</td><td>${wl(r.w, r.l)}</td>
        <td><span class="pp-rate"><i style="width:${Math.round(r.rate * 100)}%"></i></span> ${pct(r.rate)}</td></tr>`
      )
      .join('')}</tbody></table></div>`;
  }
  function mates(D, A) {
    const rows = relation(A, 'mates', (g) => g.won);
    const best = rows.filter((r) => r.n >= 2).sort((x, y) => y.rate - x.rate || y.n - x.n)[0];
    return `<section class="card"><div class="card-head"><h2>🤝 ${esc(A.name)}의 팀 동료</h2><span class="muted small">같은 팀일 때 승률</span></div>
      ${best ? `<p class="pp-note">찰떡 파트너: <b>${esc(best.name)}</b> — 같이 뛰면 ${pct(best.rate)} (${wl(best.w, best.l)})</p>` : ''}
      ${relTable(rows, '같이 뛸 때 승률')}</section>`;
  }
  function foes(D, A) {
    const rows = relation(A, 'foes', (g) => g.won);
    const nemesis = rows.filter((r) => r.n >= 2).sort((x, y) => x.rate - y.rate || y.n - x.n)[0];
    const prey = rows.filter((r) => r.n >= 2).sort((x, y) => y.rate - x.rate || y.n - x.n)[0];
    return `<section class="card"><div class="card-head"><h2>⚔️ ${esc(A.name)}의 상대 전적</h2><span class="muted small">${esc(A.name)} 기준 승률</span></div>
      ${nemesis && nemesis.rate < 0.5 ? `<p class="pp-note">천적: <b>${esc(nemesis.name)}</b> — ${wl(nemesis.w, nemesis.l)}</p>` : ''}
      ${prey && prey.rate > 0.5 ? `<p class="pp-note">먹잇감: <b>${esc(prey.name)}</b> — ${wl(prey.w, prey.l)}</p>` : ''}
      ${relTable(rows, '이길 확률')}</section>`;
  }
  function history(A) {
    return `<section class="card span-2"><div class="card-head"><h2>📜 ${esc(A.name)}의 경기 기록</h2><span class="muted small">최근 순</span></div>
      <ul class="pp-log">${A.log
        .slice()
        .reverse()
        .map(
          (g) => `<li><span class="pp-tag ${g.won ? 'win' : 'lose'}">${g.won ? '승' : '패'}</span>
          <span class="muted small">${g.game}회차${g.final ? ' · 결승' : ''}${g.cap ? ' · 👑팀장' : ''}</span>
          <span><b>${esc(g.my)}</b> <b class="gold">${g.score}</b> ${esc(g.opp)}</span>
          <span class="muted small">with ${g.mates.map(esc).join(', ')}</span></li>`
        )
        .join('')}</ul></section>`;
  }

  function rankings(D) {
    const list = (title, hint, rows, fmtRow, empty = '아직 기록이 부족해요') =>
      `<section class="card"><div class="card-head"><h2>${title}</h2><span class="muted small">${hint}</span></div>
        <ol class="rank-list">${rows.length ? rows.map((r, i) => `<li><span class="rk ${i < 3 ? 'top' + (i + 1) : ''}">${i + 1}</span>${fmtRow(r)}</li>`).join('') : `<li class="muted">${empty}</li>`}</ol></section>`;
    const P = D.people.filter((p) => p.n);
    const winRank = P.filter((p) => p.n >= 3).sort((a, b) => b.rate - a.rate || b.n - a.n).slice(0, 8);
    const duos = D.duos.filter((d) => d.n >= 2).sort((a, b) => b.rate - a.rate || b.n - a.n).slice(0, 8);
    const rivals = D.rivals.filter((r) => r.n >= 2).sort((a, b) => b.n - a.n || Math.abs(a.aw - a.bw) - Math.abs(b.aw - b.bw)).slice(0, 8);
    const avgAll = (() => {
      const xs = P.filter((p) => p.avgPrice != null).map((p) => p.avgPrice);
      return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
    })();
    const value = P.filter((p) => p.avgPrice != null && p.n >= 2 && p.rate >= 0.5 && p.avgPrice < avgAll).sort((a, b) => b.rate - a.rate || a.avgPrice - b.avgPrice).slice(0, 8);
    const finals = P.filter((p) => p.finals).sort((a, b) => b.finals - a.finals || b.finW - a.finW).slice(0, 8);
    const streaks = P.filter((p) => p.streak.best >= 2).sort((a, b) => b.streak.best - a.streak.best || b.rate - a.rate).slice(0, 8);
    const both = P.filter((p) => p.capRate != null && p.memRate != null).sort((a, b) => Math.abs(b.capRate - b.memRate) - Math.abs(a.capRate - a.memRate));
    const sets = P.filter((p) => p.n >= 2).sort((a, b) => b.sf - b.sa - (a.sf - a.sa) || b.sf - a.sf).slice(0, 8);
    const nm = (n) => `<b>${nameBtnA(n)}</b>`;
    return [
      list('🏅 경기 승률 TOP', '3경기 이상', winRank, (p) => `${nm(p.name)}<span class="muted small">${wl(p.w, p.l)}</span><span class="num gold">${pct(p.rate)}</span>`),
      list('🤝 베스트 듀오', '같은 팀 2경기 이상', duos, (d) => `${nm(d.a)}<span class="muted small">+ ${esc(d.b)} · ${wl(d.w, d.l)}</span><span class="num gold">${pct(d.rate)}</span>`),
      list('⚔️ 라이벌 매치업', '많이 맞붙은 순', rivals, (r) => `<b>${esc(r.a)} vs ${esc(r.b)}</b><span class="muted small">${r.n}경기</span><span class="num">${r.aw} : ${r.bw}</span>`),
      list('💎 저평가 선수', `승률 50%↑ · 평균 몸값 ${fmt(avgAll)} 미만`, value, (p) => `${nm(p.name)}<span class="muted small">평균 ${fmt(p.avgPrice)}골드 · ${wl(p.w, p.l)}</span><span class="num gold">${pct(p.rate)}</span>`),
      list('🏆 결승 단골', '결승 진출 횟수', finals, (p) => `${nm(p.name)}<span class="muted small">결승 ${wl(p.finW, p.finL)}</span><span class="num">${p.finals}회</span>`),
      list('🔥 최장 연승', '경기 기준 · 회차를 넘어 이어짐', streaks, (p) => `${nm(p.name)}<span class="muted small">${p.streak.now > 0 ? `현재 ${p.streak.now}연승 중` : ''}</span><span class="num gold">${p.streak.best}연승</span>`),
      list('📊 세트 득실 TOP', '2경기 이상', sets, (p) => `${nm(p.name)}<span class="muted small">${p.sf}득 ${p.sa}실</span><span class="num">${p.sf - p.sa > 0 ? '+' : ''}${p.sf - p.sa}</span>`),
      list('👑 팀장일 때 vs 팀원일 때', '둘 다 해본 사람', both, (p) => `${nm(p.name)}<span class="muted small">팀장 ${wl(p.capW, p.capL)} · 팀원 ${wl(p.memW, p.memL)}</span><span class="num">${pct(p.capRate)} / ${pct(p.memRate)}</span>`, '팀장과 팀원을 둘 다 해본 사람이 아직 없어요'),
    ].join('');
  }
  const nameBtnA = (n) => `<button type="button" class="linkish" data-pick-a="${esc(n)}">${esc(n)}</button>`;

  root.addEventListener('change', (e) => {
    const s = e.target.closest('[data-pick]');
    if (!s) return;
    pick[s.dataset.pick] = s.value;
    save();
    render();
  });
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pick-b]');
    const a = e.target.closest('[data-pick-a]');
    if (e.target.closest('[data-swap]')) [pick.a, pick.b] = [pick.b, pick.a];
    else if (b) pick.b = b.dataset.pickB;
    else if (a) {
      pick.a = a.dataset.pickA;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else return;
    save();
    render();
  });

  return { render };
}

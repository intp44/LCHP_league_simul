// 모든 역할이 공통으로 보는 화면: 현재 매물 / 타이머 / 팀 카드 / 셔플 순서 / 로그 / 접속 상태 / 효과
import {
  TEAM_COUNT,
  TEAM_COLORS,
  MEMBERS_PER_TEAM,
  FIRST_MS,
  esc,
  membersOf,
  slotsLeft,
  teamCap,
  teamName,
  playerName,
  playerMemo,
  currentHigh,
} from './model.js';
import { serverNow, onValue, ref } from './firebase.js';
import { computeStats, gameScale } from './stats-calc.js';
import { mountMatches } from './matches.js';

const $ = (id) => document.getElementById(id);

export function phaseLabel(S) {
  const r = S.round;
  switch (S.phase) {
    case 'setup': return '명단 입력 중';
    case 'ready': return `${r}라운드 대기`;
    case 'bidding': return S.paused ? `${r}라운드 · 일시정지` : `${r}라운드 진행 중`;
    case 'roundEnd': return `${r}라운드 종료`;
    case 'assignReady': return '랜덤 배분 대기';
    case 'done': return '경매 종료';
    default: return S.phase;
  }
}

/** 남은 시간(ms). 진행 중인 매물이 없으면 null */
export function remainingMs(S) {
  const c = S?.current;
  if (!c || S.phase !== 'bidding') return null;
  if (S.paused || !c.deadline) return c.remainingMs ?? FIRST_MS;
  return Math.max(0, c.deadline - serverNow());
}

export function createView(ctx) {
  let viewRound = null; // 사용자가 직접 고른 셔플 탭 (null = 자동)
  let lastEventId; // 첫 로드 시 효과를 재생하지 않기 위함
  let lastHighKey = '';

  // ---------- 역대 본선 기록 (데이터 탭과 같은 보관함) ----------
  let histP = new Map(); // 참가자 이름 → 통계
  let histC = new Map(); // 팀장 이름 → 통계
  let histLoaded = false;
  onValue(
    ref(ctx.db, 'archive'),
    (snap) => {
      const st = computeStats(snap.val() || {});
      histP = new Map(st.players.map((p) => [p.name, p]));
      histC = new Map(st.captains.map((c) => [c.name, c]));
      histLoaded = true;
      if (ctx.state) {
        renderStage(ctx.state);
        renderTeams(ctx.state);
      }
    },
    () => {} // 규칙 미적용 등으로 못 읽으면 조용히 생략
  );
  const pct = (r) => `${Math.round(r * 100)}%`;
  function playerHistHtml(name) {
    if (!histLoaded) return '';
    const h = histP.get(String(name || '').trim());
    if (!h || (!h.sold && !h.decided)) return `<span class="hist-chip new">✨ 첫 출전</span>`;
    const last = h.hist.filter((x) => !x.random).slice(-1)[0];
    const chips = [`<span class="hist-chip">본선 ${h.apps}회</span>`];
    const conv = ' title="1000골드 기준으로 환산한 역대 몸값"';
    if (h.avg != null) chips.push(`<span class="hist-chip"${conv}>평균 <b>${Math.round(h.avg)}</b></span>`);
    if (h.max != null) chips.push(`<span class="hist-chip"${conv}>최고 <b>${h.max}</b></span>`);
    if (last) chips.push(`<span class="hist-chip"${conv}>지난번 <b>${last.price}</b></span>`);
    if (h.winRate != null) chips.push(`<span class="hist-chip">우승률 <b>${pct(h.winRate)}</b> <small>${h.wins}/${h.decided}</small></span>`);
    if (h.matchRate != null) chips.push(`<span class="hist-chip">경기 승률 <b>${pct(h.matchRate)}</b> <small>${h.mw}승 ${h.ml}패</small></span>`);
    if (h.r1UnsoldRate != null && h.r1UnsoldRate > 0) chips.push(`<span class="hist-chip">1R 유찰 <b>${pct(h.r1UnsoldRate)}</b></span>`);
    if (h.avgBids != null) chips.push(`<span class="hist-chip">경쟁도 <b>${h.avgBids.toFixed(1)}</b></span>`);
    return chips.join('');
  }
  function captainHistText(name) {
    if (!histLoaded || !name) return '';
    const c = histC.get(String(name).trim());
    if (!c) return '첫 부임';
    const parts = [];
    if (c.winRate != null) parts.push(`우승률 ${pct(c.winRate)}`);
    if (c.matchRate != null) parts.push(`경기 ${c.mw}승 ${c.ml}패`);
    return parts.length ? parts.join(' · ') : `부임 ${c.apps}회`;
  }

  // ---------- 무대 ----------
  function renderStage(S) {
    $('stPhase').textContent = phaseLabel(S);
    $('stPhase').dataset.phase = S.phase;
    const order = S.orders['r' + S.round] || [];
    $('stProgress').textContent =
      S.phase === 'bidding' && S.cursor >= 0 ? `${Math.min(S.cursor + 1, order.length)} / ${order.length}` : '';
    $('stPaused').classList.toggle('hidden', !(S.phase === 'bidding' && S.paused));

    const c = S.current;
    if (c && S.phase === 'bidding') {
      $('stName').textContent = `${c.idx + 1}. ${playerName(S, c.pid)}`;
      $('stMemo').textContent = playerMemo(S, c.pid);
      $('stHist').innerHTML = playerHistHtml(playerName(S, c.pid));
      const avgP = histP.get(String(playerName(S, c.pid)).trim())?.avg;
      if (c.high) {
        const t = c.high.team;
        // 역대 평균은 1000골드 기준이라 지금 입찰가도 이 방의 환산 비율로 바꿔서 비교
        const k = gameScale({ teams: S.teams.filter((x) => x && x.active !== false) });
        const diff = avgP != null ? Math.round(c.high.amount * k - avgP) : null;
        const cmp =
          diff == null
            ? ''
            : `<div class="vs-avg ${diff > 0 ? 'up' : diff < 0 ? 'down' : ''}">${diff === 0 ? '평균가와 같음' : `${k !== 1 ? '1000G 환산 시 ' : ''}평균보다 ${diff > 0 ? '+' : '−'}${Math.abs(diff)}`}</div>`;
        $('stBid').innerHTML = `<div class="st-label">최고 입찰</div>
          <div class="bid-line"><span class="team-chip" style="--tc:${TEAM_COLORS[t]}">${esc(teamName(S, t))}</span>
          <span class="amt">${c.high.amount}</span><span class="unit">골드</span></div>${cmp}`;
      } else {
        $('stBid').innerHTML = `<div class="st-label">최고 입찰</div><div class="bid-line none">아직 입찰 없음</div>`;
      }
      const key = c.pid + ':' + currentHigh(S);
      if (lastHighKey && key !== lastHighKey && c.high) {
        $('stBid').classList.remove('bump');
        void $('stBid').offsetWidth;
        $('stBid').classList.add('bump');
      }
      lastHighKey = key;
    } else {
      lastHighKey = '';
      const msg = {
        setup: '진행자가 명단을 입력하고 있습니다',
        ready: `${S.round}라운드 시작을 기다리는 중`,
        bidding: '다음 매물 준비 중…',
        roundEnd: `${S.round}라운드가 끝났습니다`,
        assignReady: '유찰자 랜덤 배분을 기다리는 중',
        done: '경매 종료! 아래 검증 패널에서 셔플을 확인할 수 있어요',
      }[S.phase];
      $('stName').textContent = S.phase === 'done' ? '🏆 경매 종료' : '—';
      $('stHist').innerHTML = '';
      $('stMemo').textContent = msg || '';
      $('stBid').innerHTML = '';
    }
  }

  // ---------- 타이머 (100ms마다) ----------
  function tick() {
    const S = ctx.state;
    if (!S) return;
    const rem = remainingMs(S);
    const num = $('tmNum');
    const bar = $('tmBar');
    if (!num) return;
    if (rem == null || !S.current) {
      num.textContent = '--';
      bar.style.width = '0%';
      num.className = 'timer-num';
    } else {
      const dur = S.current.duration || FIRST_MS;
      num.textContent = rem <= 0 ? '판정 중' : (rem / 1000).toFixed(1);
      bar.style.width = Math.max(0, Math.min(100, (rem / dur) * 100)) + '%';
      num.className = 'timer-num' + (rem <= 3000 ? ' danger' : '') + (S.paused ? ' paused' : '');
      bar.className = rem <= 3000 ? 'danger' : '';
    }
    ctx.emit('tick');
  }

  // ---------- 팀 카드 ----------
  // 명단 입력 단계: 진행자는 입력 중인 값(ctx.setupPreview)을 미리보기, 나머지는 '확정 전'
  ctx.on('setupPreview', () => ctx.state && renderTeams(ctx.state));

  function renderTeams(S) {
    const setup = S.phase === 'setup';
    const highTeam = S.phase === 'bidding' ? S.current?.high?.team : undefined;
    const shown = S.teams.map((t, i) => i).filter((i) => (setup ? true : S.teams[i].active !== false));
    $('teams').style.setProperty('--n', shown.length > 4 ? 3 : shown.length); // 5~6팀은 3열 2줄
    $('teams').innerHTML = shown
      .map((i) => {
        const t0 = S.teams[i];
        const pv = setup ? ctx.setupPreview?.[i] : null;
        const off = setup && pv && !pv.active;
        const t = pv ? { ...t0, name: pv.name || t0.name, captain: pv.captain || t0.captain } : t0;
        const goldHtml = off
          ? `<b>—</b> 골드 <span class="tc-pre">제외</span>`
          : !setup
          ? `<b>${t.gold}</b> 골드`
          : pv && pv.gold !== ''
            ? `<b>${esc(pv.gold)}</b> 골드 <span class="tc-pre">시작 예정</span>`
            : `<b>—</b> 골드 <span class="tc-pre">명단 확정 전</span>`;
        const members = membersOf(t);
        const left = slotsLeft(t);
        const online = !!ctx.presence?.[i];
        const rows = members
          .map(
            (m) => `<li><span class="m-name">${esc(playerName(S, m.pid))}</span>
              <span class="m-memo">${esc(playerMemo(S, m.pid))}</span>
              <span class="m-price">${m.random ? '랜덤 0' : m.pre ? `<small class="m-pre">사전</small> ${m.price}` : m.price}</span></li>`
          )
          .join('');
        const empties = setup
          ? off
            ? `<li class="empty">팀장을 비워 두면 이 팀은 빠집니다</li>`
            : `<li class="empty">정원은 명단 확정 때 정해집니다</li>`
          : Array.from({ length: Math.max(0, left) }, () => `<li class="empty">빈 자리</li>`).join('');
        return `<div class="team-card ${off ? 'off' : ''} ${highTeam === i ? 'leading' : ''} ${left <= 0 ? 'full' : ''} ${
          ctx.role === 'captain' && ctx.team === i ? 'mine' : ''
        }" style="--tc:${TEAM_COLORS[i]}">
          <div class="tc-head">
            <span class="tc-name">${esc(t.name)}</span>
            <span class="dot ${online ? 'on' : ''}" title="${online ? '팀장 온라인' : '팀장 오프라인'}"></span>
          </div>
          <div class="tc-cap">👑 ${esc(t.captain || '팀장')}${t.captain && captainHistText(t.captain) ? ` <span class="cap-hist">· ${esc(captainHistText(t.captain))}</span>` : ''}</div>
          <div class="tc-gold">${goldHtml}</div>
          <ul class="tc-members">${rows}${empties}</ul>
          <div class="tc-foot">${setup ? (off ? '제외 예정' : '&nbsp;') : left <= 0 ? '정원 완료' : `남은 자리 ${left} / ${teamCap(t)}`}</div>
        </div>`;
      })
      .join('');
  }

  // ---------- 셔플 순서 ----------
  function availableRounds(S) {
    const rs = [];
    if (S.orders.r1.length) rs.push(1);
    if (S.orders.r2.length) rs.push(2);
    if (S.shuffle.r3) rs.push(3);
    return rs;
  }
  function autoRound(S) {
    if (S.shuffle.r3) return 3;
    return S.round;
  }
  function renderOrder(S) {
    const rounds = availableRounds(S);
    let r = viewRound && rounds.includes(viewRound) ? viewRound : autoRound(S);
    $('orderTabs').innerHTML = rounds
      .map((x) => `<button class="tab ${x === r ? 'on' : ''}" data-r="${x}">${x === 3 ? '랜덤배분' : x + 'R'}</button>`)
      .join('');
    $('orderTabs').querySelectorAll('button').forEach((b) =>
      b.addEventListener('click', () => {
        viewRound = Number(b.dataset.r);
        renderOrder(ctx.state);
      })
    );
    const list = $('orderList');
    if (!rounds.length) {
      list.innerHTML = `<li class="muted empty-li">명단이 확정되면 셔플 순서가 공개됩니다</li>`;
      return;
    }
    if (r === 3) {
      const inp = S.shuffle.r3.input;
      list.innerHTML = inp.players
        .map((pid) => {
          const res = S.results.r3[pid];
          const right = !res
            ? '<span class="muted">배분 대기</span>'
            : res.status === 'noslot'
              ? '<span class="noslot">자리 없음</span>'
              : `<span class="team-chip sm" style="--tc:${TEAM_COLORS[res.team]}">${esc(teamName(S, res.team))}</span> 0골드`;
          return `<li class="${res ? 'done' : ''}"><span class="o-name">${esc(playerName(S, pid))}</span><span class="o-res">${right}</span></li>`;
        })
        .join('');
      return;
    }
    const key = 'r' + r;
    let curEl = null;
    list.innerHTML = S.orders[key]
      .map((pid, idx) => {
        const res = S.results[key][pid];
        const isCur = S.phase === 'bidding' && S.round === r && S.current?.pid === pid;
        let right;
        if (isCur) right = '<span class="live">● 진행 중</span>';
        else if (res?.status === 'sold')
          right = `<span class="team-chip sm" style="--tc:${TEAM_COLORS[res.team]}">${esc(teamName(S, res.team))}</span> ${res.price}골드`;
        else if (res?.status === 'unsold') right = '<span class="unsold">유찰</span>';
        else if (res?.status === 'noslot') right = '<span class="noslot">자리 없음</span>';
        else right = '<span class="muted">대기</span>';
        return `<li class="${isCur ? 'cur' : ''} ${res ? 'done' : ''}" ${isCur ? 'data-cur="1"' : ''}>
          <span class="o-no">${idx + 1}</span>
          <span class="o-name">${esc(playerName(S, pid))}<small>${esc(playerMemo(S, pid))}</small></span>
          <span class="o-res">${right}</span></li>`;
      })
      .join('');
    curEl = list.querySelector('[data-cur]');
    if (curEl) list.scrollTop = curEl.offsetTop - list.clientHeight / 2 + curEl.clientHeight / 2;
  }

  // ---------- 로그 ----------
  function renderLog(entries) {
    const ul = $('logList');
    if (!ul) return;
    const nearBottom = ul.scrollHeight - ul.scrollTop - ul.clientHeight < 60;
    ul.innerHTML =
      entries
        .map((e) => {
          const d = e.t ? new Date(e.t) : null;
          const time = d ? d.toTimeString().slice(0, 8) : '';
          return `<li class="lg-${esc(e.type || 'info')}"><time>${time}</time><span>${esc(e.text)}</span></li>`;
        })
        .join('') || '<li class="muted">아직 기록이 없습니다</li>';
    if (nearBottom) ul.scrollTop = ul.scrollHeight;
  }

  // ---------- 접속 상태 ----------
  function renderPresence() {
    const S = ctx.state;
    const p = ctx.presence || {};
    const box = $('presence');
    const chips = [`<span class="pchip ${p.host ? 'on' : ''}"><i></i>진행자</span>`];
    for (let i = 0; i < TEAM_COUNT; i++) {
      if (S && S.phase !== 'setup' && S.teams[i].active === false) continue;
      const name = S ? teamName(S, i) : `${i + 1}팀`;
      chips.push(`<span class="pchip ${p[i] ? 'on' : ''}" style="--tc:${TEAM_COLORS[i]}"><i></i>${esc(name)}</span>`);
    }
    box.innerHTML = chips.join('');
    const banner = $('hostOfflineBanner');
    if (banner) banner.classList.toggle('hidden', !!p.host || !S || S.phase === 'done' || ctx.role === 'host');
  }

  // ---------- 효과 ----------
  function playFx(S) {
    const ev = S.lastEvent;
    if (lastEventId === undefined) {
      lastEventId = ev?.id || null;
      return;
    }
    if (!ev || ev.id === lastEventId) return;
    lastEventId = ev.id;
    const fx = $('fx');
    let html = '';
    let color = '#888';
    if (ev.type === 'sold') {
      color = TEAM_COLORS[ev.team];
      html = `<div class="fx-title">낙찰!</div><div class="fx-name">${esc(playerName(S, ev.pid))}</div>
        <div class="fx-sub">${esc(teamName(S, ev.team))} · ${ev.amount}골드</div>`;
    } else if (ev.type === 'unsold') {
      html = `<div class="fx-title">유찰</div><div class="fx-name">${esc(playerName(S, ev.pid))}</div>
        <div class="fx-sub">입찰이 없었습니다</div>`;
    } else if (ev.type === 'random') {
      color = '#a78bfa';
      html = `<div class="fx-title">랜덤 배분 완료</div><div class="fx-sub">시드가 공개되었습니다</div>`;
    } else if (ev.type === 'restart') {
      color = '#7c3aed';
      html = `<div class="fx-title">다시 경매</div><div class="fx-sub">같은 명단 · 새 셔플 순서</div>`;
    } else if (ev.type === 'undo') {
      color = '#f97316';
      html = `<div class="fx-title">되돌리기</div><div class="fx-sub">${esc(ev.text || '')}</div>`;
    } else return;
    fx.innerHTML = `<div class="fx-box ${ev.type}" style="--tc:${color}">${html}</div>`;
    fx.classList.remove('show');
    void fx.offsetWidth;
    fx.classList.add('show');
    if (ev.type === 'sold' && ctx.role === 'captain' && ev.team === ctx.team) navigator.vibrate?.(200);
  }

  // ---------- 경기 결과 (경매 종료 후) ----------
  const mv = $('matches')
    ? mountMatches($('matches'), { editable: () => ctx.role === 'host' && !!ctx.matchApi, api: () => ctx.matchApi })
    : null;
  ctx.on('matchApi', () => ctx.state && mv?.render(ctx.state, true));

  function render(S) {
    mv?.render(S);
    renderStage(S);
    renderTeams(S);
    renderOrder(S);
    renderPresence();
    playFx(S);
  }

  setInterval(tick, 100);
  return { render, renderLog, renderPresence, renderTeams: () => ctx.state && renderTeams(ctx.state) };
}

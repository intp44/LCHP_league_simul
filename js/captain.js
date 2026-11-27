// 팀장: 자리(seat)에 기기를 묶고, bidRequests 에 입찰 요청만 쓴다.
import * as fb from './firebase.js';
import { TEAM_COUNT, TEAM_COLORS, BID_STEP, esc, memberCount, teamName, minBid, toast, slotsLeft, teamCap } from './model.js';
import { remainingMs } from './view.js';

export async function initCaptain(ctx, slot, params) {
  const { db, uid, roomId } = ctx;
  const R = (p = '') => fb.ref(db, `rooms/${roomId}${p ? '/' + p : ''}`);
  const team = Number(params.get('team'));
  const token = params.get('token') || '';
  if (!(Number.isInteger(team) && team >= 0 && team < TEAM_COUNT) || !token) {
    slot.innerHTML = `<section class="card error-card"><h2>잘못된 팀장 링크</h2><p>진행자에게 링크를 다시 받아주세요.</p></section>`;
    return;
  }
  ctx.team = team;

  slot.innerHTML = `
    <section class="card bidpanel" id="bidpanel" style="--tc:${TEAM_COLORS[team]}">
      <div class="seat-msg hidden" id="seatMsg"></div>
      <div class="bp-body" id="bpBody">
        <div class="bp-head">
          <span class="team-chip" id="bpTeam"></span>
          <span class="bp-gold"><b id="bpGold">-</b> 골드</span>
          <span class="bp-slots" id="bpSlots"></span>
        </div>
        <div class="bp-status" id="bpStatus"></div>
        <div class="bp-quick">
          <button class="btn bid" data-inc="10">+10<small></small></button>
          <button class="btn bid" data-inc="50">+50<small></small></button>
          <button class="btn bid" data-inc="100">+100<small></small></button>
        </div>
        <div class="bp-custom">
          <input id="bpInput" type="number" inputmode="numeric" step="${BID_STEP}" min="${BID_STEP}" placeholder="직접 입력" />
          <button class="btn primary" id="bpSend">입찰</button>
        </div>
        <div class="bp-msg" id="bpMsg"></div>
      </div>
    </section>`;
  document.body.classList.add('has-bidbar');
  const $ = (id) => slot.querySelector('#' + id);

  // ---------- 자리 연결 ----------
  let mode = 'init'; // init | seated | blocked | released | invalid
  function setMode(m, msg = '') {
    mode = m;
    const box = $('seatMsg');
    box.classList.toggle('hidden', m === 'seated');
    $('bpBody').classList.toggle('disabled', m !== 'seated');
    box.innerHTML = msg;
    if (m === 'seated') goOnline();
    update();
  }
  async function tryClaim() {
    try {
      const cur = (await fb.get(R(`seats/${team}`))).val();
      if (cur === uid) return setMode('seated');
      if (cur) {
        return setMode(
          'blocked',
          '🔒 이 팀장 링크는 이미 <b>다른 기기</b>에 연결되어 있습니다.<br>기기를 바꾸려면 진행자에게 "연결 해제"를 요청하세요. 해제되면 자동으로 연결됩니다.'
        );
      }
      await fb.update(R(), { [`seats/${team}`]: uid, [`seatProofs/${team}`]: token });
      setMode('seated');
      toast('팀장 자리에 연결되었습니다');
    } catch (e) {
      console.error(e);
      setMode('invalid', '❌ 팀장 링크가 올바르지 않습니다 (토큰 불일치). 진행자에게 링크를 다시 받아주세요.');
    }
  }
  fb.onValue(R(`seats/${team}`), (s) => {
    const v = s.val();
    if (mode === 'seated' && v !== uid) {
      setMode('released', '🔌 진행자가 이 기기의 연결을 해제했습니다. <button class="btn sm" id="btnReclaim">이 기기로 다시 연결</button>');
      $('seatMsg').querySelector('#btnReclaim')?.addEventListener('click', tryClaim);
    } else if (mode === 'blocked' && v === null) {
      tryClaim();
    } else if (mode !== 'seated' && v === uid) {
      setMode('seated');
    }
  });

  let presenceSet = false;
  async function goOnline() {
    if (!fb.isConnected()) return;
    const pref = R(`presence/${team}`);
    try {
      await fb.onDisconnect(pref).remove();
      await fb.set(pref, true);
      presenceSet = true;
    } catch (e) {
      console.error(e);
    }
  }
  fb.onConnectionChange((c) => {
    if (c && mode === 'seated') goOnline();
  });

  // ---------- 입찰 ----------
  let pending = null;
  function msg(text, kind = '') {
    const el = $('bpMsg');
    el.textContent = text;
    el.className = 'bp-msg ' + kind;
  }

  /** 지금 이 금액으로 입찰할 수 없는 이유 (가능하면 null) */
  function blockReason(S, amount) {
    if (mode !== 'seated') return '기기가 연결되지 않았습니다';
    if (!S) return '불러오는 중';
    if (S.phase !== 'bidding' || !S.current) return '입찰 시간이 아닙니다';
    if (S.paused) return '일시정지 중';
    const rem = remainingMs(S);
    if (rem != null && rem <= 0) return '시간 종료';
    const t = S.teams[team];
    if (t.active === false) return '이번 경매에 참여하지 않는 팀입니다';
    if (slotsLeft(t) <= 0) return '팀원이 꽉 찼습니다';
    if (S.current.high?.team === team) return '현재 우리 팀이 최고 입찰 중';
    if (amount != null) {
      if (!Number.isInteger(amount) || amount % BID_STEP !== 0) return `${BID_STEP}골드 단위로 입력하세요`;
      if (amount < minBid(S)) return `최소 ${minBid(S)}골드 이상`;
      if (amount > t.gold) return `골드 부족 (보유 ${t.gold})`;
    }
    return null;
  }

  function bid(amount) {
    const S = ctx.state;
    const reason = blockReason(S, amount);
    if (reason) {
      msg(reason, 'bad');
      return;
    }
    const ref = fb.push(R('bidRequests'));
    pending = ref.key;
    msg(`${amount}골드 입찰 전송 중…`);
    fb.set(ref, { team: String(team), amount, ts: fb.serverTimestamp(), uid }).catch((e) => {
      console.error(e);
      msg('전송 실패: ' + e.message, 'bad');
    });
  }

  fb.onValue(R(`bidResults/${team}`), (s) => {
    const v = s.val();
    if (!v || v.reqId !== pending) return;
    pending = null;
    if (v.ok) msg(`✅ ${v.amount}골드 입찰 성공`, 'good');
    else msg(`❌ 거부: ${v.reason}`, 'bad');
  });

  slot.querySelectorAll('[data-inc]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const S = ctx.state;
      if (!S) return;
      bid((S.current?.high?.amount || 0) + Number(btn.dataset.inc));
    })
  );
  const sendCustom = () => {
    const v = Number($('bpInput').value);
    if (!v) return msg('금액을 입력하세요', 'bad');
    bid(v);
    $('bpInput').value = '';
  };
  $('bpSend').addEventListener('click', sendCustom);
  $('bpInput').addEventListener('keydown', (e) => e.key === 'Enter' && sendCustom());

  // ---------- 패널 갱신 ----------
  let lastSig = '';
  function update() {
    const S = ctx.state;
    if (!S) return;
    const t = S.teams[team];
    const rem = remainingMs(S);
    const sig = JSON.stringify([mode, t.gold, t.name, memberCount(t), S.phase, S.paused, S.current?.pid, S.current?.high, rem != null && rem <= 0]);
    if (sig === lastSig) return;
    lastSig = sig;
    $('bpTeam').textContent = `${teamName(S, team)} 팀장`;
    $('bpGold').textContent = t.gold;
    $('bpSlots').textContent = S.phase === 'setup' ? '명단 확정 전' : `자리 ${memberCount(t)}/${teamCap(t)}`;
    const high = S.current?.high;
    const general = blockReason(S, null);
    let status;
    if (general) status = general;
    else if (high) status = `현재 ${teamName(S, high.team)} ${high.amount}골드 · 최소 ${minBid(S)}골드`;
    else status = `첫 입찰 최소 ${minBid(S)}골드`;
    $('bpStatus').textContent = status;
    $('bpStatus').classList.toggle('blocked', !!general);
    const base = high?.amount || 0;
    slot.querySelectorAll('[data-inc]').forEach((btn) => {
      const amount = base + Number(btn.dataset.inc);
      btn.querySelector('small').textContent = `→ ${amount}`;
      btn.disabled = !!blockReason(S, amount);
    });
    $('bpSend').disabled = !!general;
    $('bpInput').placeholder = `직접 입력 (최소 ${minBid(S)})`;
  }

  ctx.on('state', update);
  ctx.on('tick', update);
  await tryClaim();
}

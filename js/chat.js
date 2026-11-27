// 채팅: 진행자·팀장·관전자 모두 사용. 팀장/진행자 표시는 보안 규칙에서 검증되므로 흉내 낼 수 없다.
import * as fb from './firebase.js';
import { esc, toast, teamName, TEAM_COLORS } from './model.js';

const MAX_LEN = 100;
const NICK_MAX = 12;
const COOLDOWN_MS = 1600; // 보안 규칙은 1.5초. 시계 오차를 고려해 화면에서는 조금 더 길게
const NICK_KEY = 'auction-chat-nick';

export function createChat(ctx, el) {
  const { db, uid, roomId } = ctx;
  const R = (p = '') => fb.ref(db, `rooms/${roomId}${p ? '/' + p : ''}`);

  el.innerHTML = `
    <div class="card-head"><h2>채팅</h2><span class="muted small" id="chatWho"></span></div>
    <ul class="chat-list" id="chatList"><li class="chat-empty muted small">아직 채팅이 없습니다</li></ul>
    <form class="chat-form" id="chatForm" autocomplete="off">
      <input id="chatNick" class="chat-nick" placeholder="닉네임" maxlength="${NICK_MAX}" />
      <input id="chatInput" class="chat-input" placeholder="메시지 (Enter로 전송)" maxlength="${MAX_LEN}" />
      <button class="btn sm primary" type="submit">전송</button>
    </form>`;
  const $ = (id) => el.querySelector('#' + id);
  const list = $('chatList');
  const nickInput = $('chatNick');
  const input = $('chatInput');
  try {
    nickInput.value = localStorage.getItem(NICK_KEY) || '';
  } catch {}
  nickInput.addEventListener('change', () => {
    try {
      localStorage.setItem(NICK_KEY, cleanNick(nickInput.value));
    } catch {}
  });

  // 내 신분: 진행자 / 팀장(기기가 자리에 연결된 경우만) / 관전자
  function identity() {
    const S = ctx.state;
    if (ctx.role === 'host' && ctx.meta?.hostUid === uid) return { role: 'host', name: '진행자' };
    if (ctx.role === 'captain' && ctx.team != null && ctx.seats?.[ctx.team] === uid) {
      const cap = S?.teams?.[ctx.team]?.captain;
      return { role: 'captain', team: String(ctx.team), name: (cap || (S ? teamName(S, ctx.team) : '팀장')).slice(0, 20) };
    }
    return { role: 'viewer', name: cleanNick(nickInput.value) };
  }
  const cleanNick = (v) => String(v || '').replace(/[👑🎙]/gu, '').trim().slice(0, NICK_MAX);

  function refresh() {
    const me = identity();
    nickInput.classList.toggle('hidden', me.role !== 'viewer');
    $('chatWho').innerHTML =
      me.role === 'host'
        ? '🎙 진행자로 참여 중'
        : me.role === 'captain'
          ? `👑 ${esc(teamName(ctx.state, ctx.team))} 팀장으로 참여 중`
          : '관전자';
    renderList();
  }

  // 메시지 목록
  let msgs = [];
  fb.onValue(fb.query(R('chat'), fb.limitToLast(100)), (snap) => {
    msgs = [];
    snap.forEach((c) => {
      msgs.push({ key: c.key, ...c.val() });
    });
    renderList();
  });

  function renderList() {
    const S = ctx.state;
    const isHost = ctx.role === 'host' && ctx.meta?.hostUid === uid;
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
    if (!msgs.length) {
      list.innerHTML = '<li class="chat-empty muted small">아직 채팅이 없습니다</li>';
      return;
    }
    list.innerHTML = msgs
      .map((m) => {
        const d = m.ts ? new Date(m.ts) : null;
        const t = d ? `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : '';
        let who;
        if (m.role === 'host') who = `<span class="chat-badge host">🎙 진행자</span>`;
        else if (m.role === 'captain') {
          const ti = Number(m.team);
          const tn = S ? teamName(S, ti) : `${ti + 1}팀`;
          who = `<span class="chat-badge cap" style="--tc:${TEAM_COLORS[ti] || '#888'}">👑 ${esc(tn)}</span><b class="chat-name">${esc(m.name)}</b>`;
        } else who = `<b class="chat-name">${esc(m.name)}</b>`;
        const del = isHost ? `<button class="chat-del" data-del="${esc(m.key)}" title="메시지 삭제">✕</button>` : '';
        return `<li class="${m.uid === uid ? 'mine' : ''}"><time>${t}</time><div class="chat-body">${who}<span class="chat-text">${esc(m.text)}</span></div>${del}</li>`;
      })
      .join('');
    if (nearBottom || msgs[msgs.length - 1]?.uid === uid) list.scrollTop = list.scrollHeight;
  }

  list.addEventListener('click', (e) => {
    const b = e.target.closest('[data-del]');
    if (!b) return;
    fb.remove(R('chat/' + b.dataset.del)).catch(() => toast('삭제 실패', 'error'));
  });

  // 전송
  let lastSent = 0;
  let sending = false;
  $('chatForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim().slice(0, MAX_LEN);
    if (!text || sending) return;
    const me = identity();
    if (me.role === 'viewer' && !me.name) {
      toast('닉네임을 먼저 입력하세요', 'error');
      nickInput.focus();
      return;
    }
    const wait = lastSent + COOLDOWN_MS - Date.now();
    if (wait > 0) return toast(`너무 빨라요 · ${Math.ceil(wait / 100) / 10}초 뒤에 보내세요`, 'error');
    if (me.role === 'viewer') {
      try {
        localStorage.setItem(NICK_KEY, me.name);
      } catch {}
    }
    const key = fb.push(R('chat')).key; // 키만 만들고 아직 쓰지 않음
    const msg = { uid, name: me.name, text, ts: fb.serverTimestamp(), role: me.role };
    if (me.team != null) msg.team = me.team;
    sending = true;
    input.value = '';
    try {
      await fb.update(R(), { ['chat/' + key]: msg, ['chatLast/' + uid]: fb.serverTimestamp() });
      lastSent = Date.now();
    } catch (err) {
      console.error(err);
      input.value = text;
      toast('전송 실패 · 너무 빠르게 보냈거나 연결이 불안정합니다', 'error');
    } finally {
      sending = false;
      input.focus();
    }
  });

  refresh();
  return { refresh };
}

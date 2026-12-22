// 진입점: URL 파라미터로 역할을 정하고 공통 구독을 연결한다.
//   (없음)                                      → 첫 화면 (방 만들기)
//   ?room=XXXX&role=host                        → 진행자
//   ?room=XXXX&role=captain&team=0&token=...    → 팀장
//   ?room=XXXX&role=viewer                      → 관전자
//   &iso=1 을 붙이면 탭마다 별도 익명 계정 (로컬 테스트용)
import * as fb from './firebase.js';
import { normalizeState, esc, toast } from './model.js';
import { createView } from './view.js';
import { createVerify } from './verify.js';
import { createChat } from './chat.js';
import { createRoom, initHost, myRooms } from './host.js';
import { initCaptain } from './captain.js';
import { createStats } from './stats.js';
import { createPeople } from './people.js';
import { createAdmin } from './admin.js';
import { createTiers } from './tiers.js';
import { createNews } from './news.js';

const params = new URLSearchParams(location.search);
const roomId = params.get('room');
const role = ['host', 'captain', 'viewer'].includes(params.get('role')) ? params.get('role') : 'viewer';
const isolated = params.get('iso') === '1';
const main = document.getElementById('main');

function fatal(html) {
  main.innerHTML = `<section class="landing"><div class="card error-card">${html}</div></section>`;
}

async function loadConfig() {
  try {
    const mod = await import('../firebase-config.js');
    if (!mod.firebaseConfig?.databaseURL) throw new Error('databaseURL 이 비어 있습니다');
    return mod.firebaseConfig;
  } catch (e) {
    fatal(`<h2>Firebase 설정이 필요합니다</h2>
      <p><code>firebase-config.example.js</code> 를 복사해 <code>firebase-config.js</code> 를 만들고 값을 채워주세요. 자세한 방법은 README 참고.</p>
      <p class="muted small">${esc(e.message)}</p>`);
    return null;
  }
}

async function main_() {
  const config = await loadConfig();
  if (!config) return;
  let session;
  try {
    session = await fb.initFirebase(config, { isolated });
  } catch (e) {
    console.error(e);
    fatal(`<h2>Firebase 연결 실패</h2><p>익명 인증이 켜져 있는지, 설정값이 맞는지 확인하세요.</p><p class="muted small">${esc(e.message)}</p>`);
    return;
  }

  setupTabs(session);
  if (!roomId) return renderLanding(session);
  if (!/^[A-Za-z0-9]{4,12}$/.test(roomId)) return fatal('<h2>잘못된 방 코드</h2>');

  let meta;
  try {
    meta = (await fb.get(fb.ref(session.db, `rooms/${roomId}/meta`))).val();
  } catch (e) {
    return fatal(`<h2>방 정보를 읽을 수 없습니다</h2><p>보안 규칙이 적용되었는지 확인하세요.</p><p class="muted small">${esc(e.message)}</p>`);
  }
  if (!meta) return fatal('<h2>존재하지 않는 방입니다</h2><p><a class="btn" href="./">처음으로</a></p>');

  // 간단한 이벤트 버스가 달린 공용 컨텍스트
  const listeners = {};
  const ctx = {
    ...session,
    roomId,
    role,
    meta,
    team: null,
    state: null,
    presence: {},
    seats: {},
    on(name, fn) {
      (listeners[name] ||= []).push(fn);
    },
    emit(name) {
      (listeners[name] || []).forEach((fn) => fn());
    },
  };

  main.innerHTML = document.getElementById('tpl-room').innerHTML;
  const roleName = { host: '진행자', captain: '팀장', viewer: '관전자' }[role];
  document.getElementById('roomInfo').innerHTML = `<span class="room-code">${esc(roomId)}</span><span class="role-badge ${role}">${roleName}</span>`;
  document.title = `경매 ${roomId} · ${roleName}`;

  const view = createView(ctx);
  const verify = createVerify(ctx, document.getElementById('verify'));
  const chat = createChat(ctx, document.getElementById('chat'));
  ctx.on('state', chat.refresh);
  ctx.on('seats', chat.refresh);
  const R = (p) => fb.ref(session.db, `rooms/${roomId}/${p}`);

  fb.onValue(R('state'), (s) => {
    ctx.state = normalizeState(s.val());
    view.render(ctx.state);
    verify.render(ctx.state);
    ctx.emit('state');
  });
  fb.onValue(fb.query(R('log'), fb.limitToLast(300)), (s) => {
    const entries = [];
    s.forEach((c) => {
      entries.push(c.val());
    });
    view.renderLog(entries);
  });
  fb.onValue(R('presence'), (s) => {
    ctx.presence = s.val() || {};
    view.renderPresence();
    view.renderTeams();
    ctx.emit('presence');
  });
  fb.onValue(R('seats'), (s) => {
    ctx.seats = s.val() || {};
    ctx.emit('seats');
  });

  const slot = document.getElementById('roleSlot');
  if (role === 'host') await initHost(ctx, slot);
  else if (role === 'captain') await initCaptain(ctx, slot, params);
}

// 상단 탭: 경매(기본) / 데이터(#data) / 뉴스(#news). 경매방 연결은 탭을 바꿔도 계속 유지된다.
function setupTabs(session) {
  const views = { data: document.getElementById('dataView'), people: document.getElementById('peopleView'), admin: document.getElementById('adminView'), tiers: document.getElementById('tiersView'), news: document.getElementById('newsView') };
  const made = {};
  const apply = () => {
    const tab = { '#data': 'data', '#people': 'people', '#news': 'news', '#admin': 'admin', '#tiers': 'tiers' }[location.hash] || 'auction';
    main.classList.toggle('hidden', tab !== 'auction');
    for (const [k, el] of Object.entries(views)) el?.classList.toggle('hidden', tab !== k); // 캐시된 옛 index.html 에는 없는 칸이 있을 수 있음
    document.querySelectorAll('#topTabs a').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab));
    document.body.classList.toggle('on-data', tab !== 'auction');
    if (tab === 'data' && !made.data) made.data = createStats(session, views.data);
    if (tab === 'tiers' && !made.tiers && views.tiers) made.tiers = createTiers(session, views.tiers);
    if (tab === 'admin' && !made.admin && views.admin) made.admin = createAdmin(session, views.admin);
    if (tab === 'people' && !made.people && views.people) made.people = createPeople(session, views.people);
    if (tab === 'news' && !made.news) made.news = createNews(session, views.news);
  };
  document.querySelector('#topTabs a[data-tab="auction"]').addEventListener('click', (e) => {
    e.preventDefault();
    history.replaceState(null, '', location.pathname + location.search);
    apply();
  });
  window.addEventListener('hashchange', apply);
  apply();
}

function renderLanding(session) {
  main.innerHTML = document.getElementById('tpl-landing').innerHTML;
  const keep = isolated ? '&iso=1' : '';
  const PW_KEY = 'auction-create-pw';
  const pwIn = document.getElementById('createPw');
  const pwSave = document.getElementById('createPwSave');
  try {
    const saved = localStorage.getItem(PW_KEY);
    if (saved) (pwIn.value = saved), (pwSave.checked = true);
  } catch {}
  pwIn.addEventListener('keydown', (e) => e.key === 'Enter' && document.getElementById('btnCreate').click());
  document.getElementById('btnCreate').addEventListener('click', async (e) => {
    const pw = pwIn.value;
    if (!pw) {
      toast('방 만들기 비밀번호를 입력하세요', 'error');
      return pwIn.focus();
    }
    e.target.disabled = true;
    e.target.textContent = '방 만드는 중…';
    try {
      const id = await createRoom(session, pw, document.getElementById('createOfficial').checked);
      try {
        if (pwSave.checked) localStorage.setItem(PW_KEY, pw);
        else localStorage.removeItem(PW_KEY);
      } catch {}
      location.href = `?room=${id}&role=host${keep}`;
    } catch (err) {
      console.error(err);
      toast('방 생성 실패: ' + err.message, 'error');
      e.target.disabled = false;
      e.target.textContent = '🎙 새 경매방 만들기 (진행자)';
    }
  });
  const join = () => {
    const v = document.getElementById('joinInput').value.trim();
    if (!v) return;
    try {
      const u = new URL(v, location.href);
      location.href = location.pathname + u.search;
    } catch {
      toast('링크 형식이 아닙니다', 'error');
    }
  };
  document.getElementById('btnJoin').addEventListener('click', join);
  document.getElementById('joinInput').addEventListener('keydown', (e) => e.key === 'Enter' && join());
  const rooms = myRooms();
  if (rooms.length) {
    document.getElementById('myRooms').innerHTML = `<hr /><div class="lbl">이 브라우저에서 만든 방 (진행자로 다시 열기)</div>
      <div class="my-rooms">${rooms
        .map((r) => `<a class="btn sm ghost" href="?room=${esc(r.id)}&role=host${keep}">${esc(r.id)} <small>${new Date(r.at).toLocaleString()}</small></a>`)
        .join('')}</div>`;
  }
}

main_();

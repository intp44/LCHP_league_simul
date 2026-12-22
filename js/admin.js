// 🛠 관리 탭: 관리자 비밀번호(config/adminPassword)를 아는 사람만 통계 기록(경기 결과·우승 팀·회차 삭제)을 고칠 수 있다.
// 비밀번호는 adminProof/{내 uid} 에 한 번 써서 증명한다 (규칙이 config/adminPassword 와 같을 때만 쓰기를 허락, 아무도 못 읽음).
// 비밀번호를 콘솔에서 바꾸면 예전 증명은 자동으로 무효가 된다.
import * as fb from './firebase.js';
import { esc, toast } from './model.js';
import { computeStats } from './stats-calc.js';
import { mountMatches } from './matches.js';

const LS = 'admin-ok';
const arrOf = (v) => (v == null ? [] : Array.isArray(v) ? v.filter((x) => x != null) : Object.values(v));
const date = (t) => (t ? new Date(t).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric', weekday: 'short' }) : '');

export function createAdmin(session, root) {
  const { db, uid } = session;
  let archives = {};
  let loaded = false;
  let unlocked = false;
  let pick = '';
  try {
    unlocked = localStorage.getItem(LS) === uid;
  } catch {}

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
        if (!retried) {
          retried = true;
          setTimeout(sub, 1500);
          return;
        }
        root.innerHTML = `<section class="card error-card"><h2>기록을 읽을 수 없습니다</h2><p>새로고침해 보세요.</p><p class="muted small">${esc(err.message)}</p></section>`;
      }
    );
  sub();

  function lock(msg) {
    unlocked = false;
    try {
      localStorage.removeItem(LS);
    } catch {}
    render();
    if (msg) toast(msg, 'error');
  }
  async function write(id, upd, okMsg) {
    try {
      await fb.update(fb.ref(db, 'archive/' + id), upd);
      if (okMsg) toast(okMsg);
      return true;
    } catch (err) {
      if (/permission/i.test(err.message)) lock('관리자 인증이 풀렸습니다 (비밀번호가 바뀌었을 수 있어요). 다시 입력해 주세요.');
      else toast('저장 실패: ' + err.message, 'error');
      return false;
    }
  }

  function render() {
    if (!unlocked) {
      root.innerHTML = `<section class="data-wrap admin">
        <div class="data-head"><h1>🛠 <span class="grad">관리</span></h1><p class="muted">경기 결과·우승 팀 입력, 회차 삭제 — 관리자 비밀번호가 필요합니다</p></div>
        <section class="card admin-lock">
          <form data-unlock>
            <label>관리자 비밀번호 <input type="password" name="pw" autocomplete="current-password" required /></label>
            <button class="btn primary" type="submit">잠금 해제</button>
          </form>
          <p class="muted small">한 번 풀면 이 브라우저에서는 계속 열려 있어요. 다른 기기에서도 비밀번호만 알면 관리할 수 있습니다.</p>
        </section></section>`;
      return;
    }
    if (!loaded) return (root.innerHTML = '<div class="center-msg">기록 불러오는 중…</div>');
    const S = computeStats(archives);
    const games = S.games.slice().reverse(); // 최신 회차 먼저
    if (!games.length) {
      root.innerHTML = `<section class="data-wrap admin"><div class="data-head"><h1>🛠 <span class="grad">관리</span></h1></div>
        <section class="card"><p class="muted">아직 본선 기록이 없어요.</p><button class="btn ghost sm" data-lock>🔒 잠그기</button></section></section>`;
      return;
    }
    if (!games.some((g) => g.id === pick)) pick = games[0].id;
    const g = games.find((x) => x.id === pick);
    const a = archives[pick];
    const teams = arrOf(a.teams);
    root.innerHTML = `<section class="data-wrap admin">
      <div class="data-head"><h1>🛠 <span class="grad">관리</span></h1>
        <p class="muted">여기서 고친 내용은 경매 데이터·개인 데이터 탭에 바로 반영됩니다 <button class="btn ghost sm" data-lock>🔒 잠그기</button></p></div>

      <section class="card admin-bar">
        <label>회차 <select data-pick>${games
          .map((x) => `<option value="${esc(x.id)}" ${x.id === pick ? 'selected' : ''}>${x.no}회차 ${date(x.endedAt)}${x.manual ? ' (사진 기록)' : ''}</option>`)
          .join('')}</select></label>
        <label>🏆 우승 팀 <select data-winner>
          <option value="">미정</option>
          ${teams.map((t) => `<option value="${t.i}" ${a.winner === t.i ? 'selected' : ''}>${esc(t.name)} (${esc(t.captain)})</option>`).join('')}
        </select></label>
        <span class="muted small">경기 ${g.matches || 0}개 · 팀 ${teams.length}개</span>
        <button class="btn ghost sm danger" data-del>이 회차 통계에서 빼기</button>
      </section>

      <div class="card matches-card" id="adMatches"></div>
    </section>`;

    const list = () => arrOf(archives[pick]?.matches).map((m) => ({ a: m.a, b: m.b, sa: m.sa, sb: m.sb, final: !!m.final }));
    const st = { phase: 'done', teams: [], matches: {}, winner: typeof a.winner === 'number' ? a.winner : null };
    for (const t of teams) st.teams[t.i] = { name: t.name, captain: t.captain, active: true };
    for (let i = 0; i < st.teams.length; i++) if (!st.teams[i]) st.teams[i] = { active: false };
    list().forEach((m, k) => (st.matches['m' + k] = { ...m, at: k }));
    const id = pick;
    const api = {
      async save(m) {
        const upd = { matches: [...list(), { a: m.a, b: m.b, sa: m.sa, sb: m.sb, final: !!m.final }] };
        if (m.final) upd.winner = m.sa > m.sb ? m.a : m.b;
        return write(id, upd, m.final ? '🏆 결승 결과와 우승 팀을 저장했습니다' : '경기 결과를 저장했습니다');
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
        await write(id, upd, '경기 기록을 지웠습니다');
      },
    };
    const el = root.querySelector('#adMatches');
    mountMatches(el, { editable: () => true, api: () => api }).render(st, true);
    const h = el.querySelector('.card-head h2');
    if (h) h.textContent = `⚔️ ${g.no}회차 경기 결과`;
  }

  root.addEventListener('submit', async (e) => {
    if (!e.target.matches('[data-unlock]')) return;
    e.preventDefault();
    const pw = e.target.pw.value;
    try {
      await fb.set(fb.ref(db, 'adminProof/' + uid), pw);
      unlocked = true;
      try {
        localStorage.setItem(LS, uid);
      } catch {}
      toast('관리 모드가 열렸습니다');
      render();
    } catch {
      toast('비밀번호가 맞지 않습니다', 'error');
    }
  });
  root.addEventListener('change', (e) => {
    if (e.target.matches('[data-pick]')) {
      pick = e.target.value;
      render();
    } else if (e.target.matches('[data-winner]')) {
      const v = e.target.value === '' ? null : Number(e.target.value);
      write(pick, { winner: v }, v === null ? '우승 팀을 미정으로 바꿨습니다' : '우승 팀을 저장했습니다');
    }
  });
  root.addEventListener('click', async (e) => {
    if (e.target.closest('[data-lock]')) {
      await fb.remove(fb.ref(db, 'adminProof/' + uid)).catch(() => {});
      lock();
      toast('관리 모드를 잠갔습니다');
    } else if (e.target.closest('[data-del]')) {
      const no = computeStats(archives).games.find((x) => x.id === pick)?.no;
      if (prompt(`${no}회차 기록을 통째로 지웁니다 (경기 결과 포함, 되돌릴 수 없음).\n진행하려면 "삭제"라고 입력하세요.`) !== '삭제') return;
      try {
        await fb.remove(fb.ref(db, 'archive/' + pick));
        toast(`${no}회차 기록을 지웠습니다`);
      } catch (err) {
        if (/permission/i.test(err.message)) lock('관리자 인증이 풀렸습니다. 다시 입력해 주세요.');
        else toast('삭제 실패: ' + err.message, 'error');
      }
    }
  });

  return { render };
}

// 뉴스 탭: 진행자(방 만들기 비밀번호를 아는 사람)가 올린 특집 기사를 신문 1면처럼 보여준다.
// 기사 쓰기/수정/삭제는 보안 규칙에서 비밀번호(config/createPassword)와 비교해 허용한다. 비밀번호는 newsProof 에만 쓰이고 아무도 읽을 수 없다.
import * as fb from './firebase.js';
import { esc, toast } from './model.js';

const PW_KEY = 'auction-create-pw';
const fmtDate = (t) => (t ? new Date(t).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' }) : '');

/** 아주 작은 마크다운: ## 소제목, ### 작은 제목, **굵게**, *기울임*, - 목록, --- 구분선, > 인용, 빈 줄 = 문단 */
export function renderMarkdown(src) {
  const inline = (s) =>
    esc(s)
      .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
      .replace(/(^|[^*])\*([^*\s][^*]*?)\*/g, '$1<i>$2</i>');
  const lines = String(src || '').replace(/\r/g, '').split('\n');
  const html = [];
  let para = [];
  let list = null;
  const flushPara = () => {
    if (para.length) html.push(`<p>${para.map(inline).join('<br>')}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list) html.push(`<ul>${list.map((li) => `<li>${inline(li)}</li>`).join('')}</ul>`);
    list = null;
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    let m;
    if ((m = line.match(/^###\s+(.*)/))) {
      flushPara(), flushList();
      html.push(`<h4>${inline(m[1])}</h4>`);
    } else if ((m = line.match(/^##\s+(.*)/))) {
      flushPara(), flushList();
      html.push(`<h3>${inline(m[1])}</h3>`);
    } else if (/^---+$/.test(line.trim())) {
      flushPara(), flushList();
      html.push('<hr>');
    } else if ((m = line.match(/^\s*[-•]\s+(.*)/))) {
      flushPara();
      (list ||= []).push(m[1]);
    } else if ((m = line.match(/^>\s?(.*)/))) {
      flushPara(), flushList();
      html.push(`<blockquote>${inline(m[1])}</blockquote>`);
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara();
  flushList();
  return html.join('');
}

export function createNews(session, root) {
  const { db } = session;
  let items = [];
  let editing = null; // null | 'new' | 기사 id
  let openId = null; // 펼쳐 읽는 기사

  root.innerHTML = `<div class="center-msg">뉴스 불러오는 중…</div>`;
  fb.onValue(
    fb.ref(db, 'news'),
    (snap) => {
      const v = snap.val() || {};
      items = Object.entries(v)
        .map(([id, a]) => ({ id, ...a }))
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      if (!editing) render();
    },
    (err) => {
      root.innerHTML = `<section class="card error-card"><h2>뉴스를 읽을 수 없습니다</h2><p>Firebase 보안 규칙에 <code>news</code> 항목이 적용되었는지 확인하세요.</p><p class="muted small">${esc(err.message)}</p></section>`;
    }
  );

  function savedPw() {
    try {
      return localStorage.getItem(PW_KEY) || '';
    } catch {
      return '';
    }
  }

  function render() {
    if (editing) return renderEditor();
    const [lead, ...rest] = items;
    const card = (a, big) => `
      <article class="news-card ${big ? 'lead' : ''} ${openId === a.id ? 'open' : ''}" data-open="${esc(a.id)}">
        ${a.kicker ? `<div class="nc-kicker">${esc(a.kicker)}</div>` : ''}
        <h2 class="nc-title">${esc(a.title)}</h2>
        ${a.subtitle ? `<p class="nc-sub">${esc(a.subtitle)}</p>` : ''}
        <div class="nc-meta">${esc(a.author || '렁키즈일보')} · ${fmtDate(a.createdAt)}${a.updatedAt && a.updatedAt - (a.createdAt || 0) > 60000 ? ' · 수정됨' : ''}</div>
        ${big || openId === a.id
          ? `<div class="nc-body">${renderMarkdown(a.body)}</div>
             <div class="nc-tools"><button class="btn sm ghost" data-edit="${esc(a.id)}">✏️ 수정</button><button class="btn sm ghost danger" data-del="${esc(a.id)}">🗑 삭제</button></div>`
          : `<p class="nc-excerpt">${esc(String(a.body || '').replace(/[#*>\-]/g, '').replace(/\s+/g, ' ').slice(0, 120))}…</p><span class="nc-more">기사 읽기 →</span>`}
      </article>`;
    root.innerHTML = `
      <section class="news-wrap">
        <header class="masthead">
          <div class="mh-top"><span>${fmtDate(Date.now())}</span><span>롤체병동 공식 소식지</span></div>
          <h1>렁키즈일보</h1>
          <div class="mh-bottom"><span>📰 특집 기사 ${items.length}건</span><button class="btn sm primary" id="nwWrite">✍️ 기사 쓰기</button></div>
        </header>
        ${
          items.length
            ? `${card(lead, true)}${rest.length ? `<div class="news-grid">${rest.map((a) => card(a, false)).join('')}</div>` : ''}`
            : `<section class="card empty-card"><h2>아직 기사가 없어요</h2><p>본선이 끝나면 <b>✍️ 기사 쓰기</b>로 특집 기사를 올려보세요. 방 만들기 비밀번호가 필요합니다.</p></section>`
        }
      </section>`;
  }

  function renderEditor() {
    const a = editing === 'new' ? {} : items.find((x) => x.id === editing) || {};
    root.innerHTML = `
      <section class="news-wrap">
        <section class="card news-editor">
          <div class="card-head"><h2>${editing === 'new' ? '✍️ 새 기사' : '✏️ 기사 수정'}</h2><button class="btn sm ghost" id="nwCancel">취소</button></div>
          <form id="nwForm" class="nw-form">
            <label>말머리 <span class="muted small">(선택 · 예: 경매면, 3회차 특집)</span><input name="kicker" maxlength="30" value="${esc(a.kicker || '')}" /></label>
            <label>제목<input name="title" maxlength="120" required value="${esc(a.title || '')}" /></label>
            <label>부제 <span class="muted small">(선택)</span><input name="subtitle" maxlength="200" value="${esc(a.subtitle || '')}" /></label>
            <label>글쓴이 <span class="muted small">(선택 · 비우면 렁키즈일보)</span><input name="author" maxlength="30" value="${esc(a.author || '')}" /></label>
            <label>본문
              <textarea name="body" rows="18" maxlength="20000" required placeholder="## 소제목&#10;문단은 빈 줄로 나눕니다. **굵게**, *기울임*&#10;- 목록&#10;---  (구분선)">${esc(a.body || '')}</textarea></label>
            <p class="muted small">사용 가능한 서식: <code>## 소제목</code> <code>**굵게**</code> <code>*기울임*</code> <code>- 목록</code> <code>&gt; 인용</code> <code>---</code></p>
            <label>방 만들기 비밀번호<input name="pw" type="password" required value="${esc(savedPw())}" autocomplete="current-password" /></label>
            <div class="nw-actions"><button type="button" class="btn ghost" id="nwPreview">미리보기</button><button type="submit" class="btn primary">${editing === 'new' ? '올리기' : '저장'}</button></div>
          </form>
          <div id="nwPreviewBox" class="news-card lead preview hidden"></div>
        </section>
      </section>`;
    const form = root.querySelector('#nwForm');
    root.querySelector('#nwCancel').onclick = () => {
      editing = null;
      render();
    };
    root.querySelector('#nwPreview').onclick = () => {
      const f = new FormData(form);
      const box = root.querySelector('#nwPreviewBox');
      box.classList.remove('hidden');
      box.innerHTML = `${f.get('kicker') ? `<div class="nc-kicker">${esc(f.get('kicker'))}</div>` : ''}<h2 class="nc-title">${esc(f.get('title'))}</h2>${f.get('subtitle') ? `<p class="nc-sub">${esc(f.get('subtitle'))}</p>` : ''}<div class="nc-body">${renderMarkdown(f.get('body'))}</div>`;
      box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      const f = new FormData(form);
      const pw = String(f.get('pw') || '');
      const id = editing === 'new' ? `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}` : editing;
      const prev = items.find((x) => x.id === id);
      const data = {
        kicker: String(f.get('kicker') || '').trim(),
        title: String(f.get('title') || '').trim(),
        subtitle: String(f.get('subtitle') || '').trim(),
        author: String(f.get('author') || '').trim(),
        body: String(f.get('body') || ''),
        createdAt: prev?.createdAt || fb.serverTimestamp(),
        updatedAt: fb.serverTimestamp(),
      };
      try {
        await fb.update(fb.ref(db), { ['news/' + id]: data, ['newsProof/' + id]: pw });
        try {
          localStorage.setItem(PW_KEY, pw);
        } catch {}
        toast(editing === 'new' ? '기사를 올렸습니다' : '기사를 수정했습니다');
        editing = null;
        openId = id;
        render();
      } catch (err) {
        toast(/permission/i.test(err.code || err.message) ? '비밀번호가 틀렸습니다' : '저장 실패: ' + err.message, 'error');
      }
    };
  }

  root.addEventListener('click', async (e) => {
    if (e.target.closest('#nwWrite')) {
      editing = 'new';
      return render();
    }
    const ed = e.target.closest('[data-edit]');
    if (ed) {
      e.stopPropagation();
      editing = ed.dataset.edit;
      return render();
    }
    const del = e.target.closest('[data-del]');
    if (del) {
      e.stopPropagation();
      if (!confirm('이 기사를 삭제할까요?')) return;
      const pw = savedPw() || prompt('방 만들기 비밀번호') || '';
      try {
        await fb.update(fb.ref(db), { ['news/' + del.dataset.del]: null, ['newsProof/' + del.dataset.del]: pw });
        toast('기사를 삭제했습니다');
      } catch (err) {
        toast(/permission/i.test(err.code || err.message) ? '비밀번호가 틀렸습니다' : '삭제 실패: ' + err.message, 'error');
      }
      return;
    }
    const card = e.target.closest('.news-card[data-open]');
    if (card && !card.classList.contains('lead') && !e.target.closest('button')) {
      openId = openId === card.dataset.open ? null : card.dataset.open;
      render();
    }
  });

  return { render };
}

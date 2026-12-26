//@name chat_bookmark
//@api 3.0
//@version 1.5.0
//@display-name Chat Bookmark
//@update-url https://raw.githubusercontent.com/sae-chi/RisuAIPlugin/refs/heads/main/chat_bookmark.js

// 보안 점검
// 요청 권한: 기본은 없음. "화면 모양도 함께 저장"을 켤 때만 mainDom(리수 채팅 화면 HTML 읽기)을,
//            인레이 이미지가 든 메시지를 화면 저장할 때만 inlay(인레이 이미지 읽기)를 요청합니다.
//            거절하면 원문만 저장하거나 해당 이미지를 자리표시로 바꿉니다.
// 네트워크 전송: 없음. 외부 이미지·폰트·코드·업데이트 주소도 사용하지 않습니다. 아이콘은 인라인 SVG입니다.
//               화면 저장 시 외부 이미지는 불러오지 않고 자리표시로 바꾸며, CSS의 외부 url()·@import도 제거합니다.
// 저장 위치: pluginStorage (세이브에 포함). db 권한을 받은 다른 플러그인이 읽을 수 있으며 비밀 저장소가 아닙니다.

(async () => {
  'use strict';

  const api = globalThis.Risuai || globalThis.risuai;
  if (!api) {
    console.error('[Chat Bookmark] RisuAI API를 찾을 수 없습니다.');
    return;
  }

  const TAG = '[Chat Bookmark]';
  const VERSION = '1.5.0';
  const SCHEMA = 1;
  const INDEX_KEY = 'chat-bookmark:index:v1';
  const SETTINGS_KEY = 'chat-bookmark:settings:v1';
  const CLIP_PREFIX = 'chat-bookmark:clip:';
  const TRANS_PREFIX = 'chat-bookmark:trans:';
  const HTML_PREFIX = 'chat-bookmark:html:';
  const CSS_PREFIX = 'chat-bookmark:css:';
  const IMG_PREFIX = 'chat-bookmark:img:';
  const IMG_REF = 'osb-img:';               // 화면 HTML 안의 이미지 참조 (실제 데이터는 IMG_PREFIX 키에 한 번만 저장)
  const PACK_PREFIX = 'gz1:';
  const MAX_IMAGE_BYTES = 3 * 1024 * 1024;   // 이보다 큰 이미지는 자리표시
  const MAX_CSS_CHARS = 800000;
  const BUTTON_ID = 'chat-bookmark-open';
  const SETTING_ID = 'chat-bookmark-setting';
  const ROOT_ALL = '__all';
  const ROOT_UNFILED = '__unfiled';
  const MOBILE_QUERY = '(max-width: 720px)';
  const THEMES = ['auto', 'light', 'dark'];
  const THEME_LABEL = { auto: '시스템 설정 따름', light: '라이트 모드', dark: '다크 모드' };

  // ───────────────────────── 상태 ─────────────────────────
  const state = {
    index: { schema: SCHEMA, folders: [], clips: {} },
    settings: { theme: 'auto', captureHtml: false },
    bodies: new Map(),          // clipId → 본문
    translations: new Map(),    // clipId → 저장된 번역본
    bodiesLoaded: false,
    folder: ROOT_ALL,
    collapsed: new Set(),
    tagFilter: new Set(),
    tagMode: 'and',
    search: '',
    sort: 'new',
    selectMode: false,
    selected: new Set(),
    detailId: null,
    detailEdit: null,           // null | 'text' | 'trans'
    detailEnter: false,         // 상세 창을 막 연 경우에만 등장 애니메이션
    sheetOpen: false,           // 모바일 상세 보기의 폴더·태그·메모 바텀시트
    detailView: 'auto',         // auto | html | trans | text
    chatHidden: false,          // 넓은 화면: 채팅 패널 접기
    mobilePanel: 'none',        // 좁은 화면: none | side | chat
    picker: null,               // { charName, chatName, chaId, chatKey, items, selected, showUser, folderId, tags } | { loading } | { error }
    parts: [],
  };

  // ───────────────────────── 아이콘 (인라인 SVG) ─────────────────────────
  const ICONS = {
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    layers: '<path d="m12 3 9 5-9 5-9-5 9-5z"/><path d="m3 13 9 5 9-5"/>',
    inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1z"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    folderPlus: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 10v6M9 13h6"/>',
    tag: '<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.2"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
    move: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5M12 15V3"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5M12 3v12"/>',
    chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
    monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>',
    film: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m10 9 5 3-5 3z"/>',
    left: '<path d="m15 18-6-6 6-6"/>',
    right: '<path d="m9 18 6-6-6-6"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    up: '<path d="m18 15-6-6-6 6"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    checkSquare: '<path d="m9 11 3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
    bookmark: '<path d="m19 21-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>',
    note: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    languages: '<path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/>',
  };
  const icon = (name, size = 16) => `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;

  // ───────────────────────── 유틸 ─────────────────────────
  const makeId = () => {
    const a = new Uint8Array(8);
    crypto.getRandomValues(a);
    return Date.now().toString(36) + Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
  };

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // 원문을 읽기 좋게 표시 (HTML은 모두 이스케이프): 문단, 굵게·기울임·코드, 대사 강조
  function renderText(text) {
    const src = String(text || '').replace(/\r\n?/g, '\n').trim();
    if (!src) return '<p class="muted">(내용 없음)</p>';
    const blocks = [];
    const parts = src.split(/(```[\s\S]*?```)/g);
    for (const part of parts) {
      if (part.startsWith('```') && part.endsWith('```')) {
        blocks.push(`<pre>${esc(part.slice(3, -3).replace(/^[^\n]*\n/, ''))}</pre>`);
        continue;
      }
      for (const para of part.split(/\n{2,}/)) {
        if (!para.trim()) continue;
        let h = esc(para.trim());
        h = h.replace(/`([^`\n]+)`/g, '<code>$1</code>');
        h = h.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
        h = h.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>');
        h = h.replace(/(&quot;(?:(?!&quot;)[^\n])+&quot;|“[^”\n]+”|「[^」\n]+」|『[^』\n]+』)/g, '<span class="dlg">$1</span>');
        h = h.replace(/\n/g, '<br>');
        blocks.push(`<p>${h}</p>`);
      }
    }
    return blocks.join('');
  }

  // 목록 미리보기용: HTML 태그와 마크다운 기호를 걷어낸 한 줄 텍스트
  const preview = (text, n = 160) => {
    const t = String(text || '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/```/g, ' ')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*\n]+)\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    return t.length > n ? t.slice(0, n) + '…' : t;
  };

  // 현재 채팅 패널 표시 전용: <Thoughts> 태그 내부 내용을 화면에서만 가린다 (저장 데이터는 건드리지 않음)
  const THOUGHTS_TAG_RE = /<Thoughts\b[^>]*>[\s\S]*?<\/Thoughts\s*>/gi;
  const THOUGHTS_DETAILS_RE = /<details>\s*<summary>[^<]*(?:thoughts?|생각|사고|思考|cot)[^<]*<\/summary>[\s\S]*?<\/details>/gi;
  function stripThoughtsForPickerDisplay(text, originalText = '', isTranslated = false) {
    let out = String(text || '').replace(THOUGHTS_TAG_RE, ' ');
    if (isTranslated && /<Thoughts\b[^>]*>[\s\S]*?<\/Thoughts\s*>/i.test(String(originalText || ''))) {
      out = out.replace(THOUGHTS_DETAILS_RE, ' ');
    }
    return out;
  }

  const fmtDate = (ms, withTime = true) => {
    if (!ms) return '';
    const d = new Date(ms);
    const p = (x) => String(x).padStart(2, '0');
    const date = `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())}`;
    return withTime ? `${date} ${p(d.getHours())}:${p(d.getMinutes())}` : date;
  };

  const tagHue = (name) => {
    let h = 0;
    for (const ch of name) h = (h * 31 + ch.codePointAt(0)) % 360;
    return h;
  };

  const parseTags = (s) => Array.from(new Set(String(s || '').split(/[,#\n]/).map((t) => t.trim()).filter(Boolean)));
  const isMobile = () => window.matchMedia(MOBILE_QUERY).matches;

  let toastTimer = null;
  function toast(msg, kind = 'info') {
    const el = document.getElementById('osb-toast');
    if (!el) return;
    el.innerHTML = `${kind === 'success' ? icon('check', 15) : ''}<span>${esc(msg)}</span>`;
    el.className = 'show ' + kind;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = ''; }, 2400);
  }

  // ───────────────────────── 테마 ─────────────────────────
  const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
  const resolvedTheme = () => (state.settings.theme === 'auto' ? (systemDark.matches ? 'dark' : 'light') : state.settings.theme);
  const applyTheme = () => { document.documentElement.dataset.theme = resolvedTheme(); };
  systemDark.addEventListener?.('change', () => { if (state.settings.theme === 'auto') applyTheme(); });

  function cycleTheme() {
    const i = THEMES.indexOf(state.settings.theme);
    state.settings.theme = THEMES[(i + 1) % THEMES.length];
    applyTheme();
    saveSettings();
    toast(THEME_LABEL[state.settings.theme]);
    render();
  }
  const themeIcon = () => icon(state.settings.theme === 'auto' ? 'monitor' : state.settings.theme === 'light' ? 'sun' : 'moon', 17);

  // ───────────────────────── 내부 모달 ─────────────────────────
  // 브라우저 기본 prompt/confirm 대신 쓰는 UI 안 모달. 취소하면 null을 돌려준다.
  let modalResolve = null;
  const modalOpen = () => modalResolve !== null;

  function openModal({ title, desc = '', input = null, select = null, okText = '확인', danger = false }) {
    if (modalResolve) finishModal(false);
    return new Promise((resolve) => {
      modalResolve = resolve;
      const m = document.getElementById('osb-modal');
      m.innerHTML = `
        <div class="modal-box" role="dialog" aria-modal="true">
          <h3>${esc(title)}</h3>
          ${desc ? `<p class="modal-desc">${esc(desc)}</p>` : ''}
          ${input ? `<input class="field" id="osb-modal-input" value="${esc(input.value || '')}" placeholder="${esc(input.placeholder || '')}"${input.list ? ' list="osb-tag-list"' : ''}>` : ''}
          ${select ? `<select class="field" id="osb-modal-select">${select}</select>` : ''}
          <div class="modal-actions">
            <button class="btn ghost" data-act="modal-cancel">취소</button>
            <button class="btn ${danger ? 'danger-fill' : 'primary'}" data-act="modal-ok">${esc(okText)}</button>
          </div>
        </div>`;
      m.className = 'show';
      setTimeout(() => {
        const target = document.getElementById('osb-modal-input') || document.getElementById('osb-modal-select') || m.querySelector('[data-act="modal-ok"]');
        target?.focus();
        if (target?.select && target.tagName === 'INPUT') target.select();
      }, 0);
    });
  }

  function finishModal(ok) {
    const resolve = modalResolve;
    if (!resolve) return;
    let value = null;
    if (ok) {
      const inp = document.getElementById('osb-modal-input');
      const sel = document.getElementById('osb-modal-select');
      value = inp ? inp.value : sel ? sel.value : true;
    }
    modalResolve = null;
    const m = document.getElementById('osb-modal');
    m.className = '';
    m.innerHTML = '';
    resolve(value);
  }

  const askInput = (title, desc, value = '', opts = {}) => openModal({ title, desc, input: { value, ...opts } });
  const askConfirm = (title, desc, okText = '확인', danger = false) => openModal({ title, desc, okText, danger });
  const askSelect = (title, desc, optionsHtml) => openModal({ title, desc, select: optionsHtml, okText: '이동' });

  // ───────────────────────── 저장소 ─────────────────────────
  // 쓰기는 순서대로 처리해 경합을 막는다.
  let writeChain = Promise.resolve();
  const enqueue = (fn) => {
    writeChain = writeChain.then(fn).catch((e) => {
      console.error(TAG, '저장 실패', e);
      toast('저장에 실패했습니다: ' + (e?.message || e), 'error');
    });
    return writeChain;
  };

  async function loadIndex() {
    try {
      const raw = await api.pluginStorage.getItem(INDEX_KEY);
      if (raw) {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (parsed && typeof parsed === 'object') {
          state.index = {
            schema: SCHEMA,
            folders: Array.isArray(parsed.folders) ? parsed.folders : [],
            clips: parsed.clips && typeof parsed.clips === 'object' ? parsed.clips : {},
          };
        }
      }
    } catch (e) {
      console.error(TAG, '목록을 불러오지 못했습니다.', e);
      toast('저장된 목록을 불러오지 못했습니다.', 'error');
    }
    try {
      const raw = await api.pluginStorage.getItem(SETTINGS_KEY);
      const parsed = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
      if (parsed && THEMES.includes(parsed.theme)) state.settings.theme = parsed.theme;
      if (parsed && typeof parsed.captureHtml === 'boolean') state.settings.captureHtml = parsed.captureHtml;
    } catch { /* 설정이 없거나 손상되면 기본값 */ }
  }

  async function loadBodies() {
    if (state.bodiesLoaded) return;
    const ids = Object.keys(state.index.clips).filter((id) => !state.bodies.has(id));
    const transIds = Object.keys(state.index.clips).filter((id) => state.index.clips[id]?.hasTrans && !state.translations.has(id));
    const [results, transResults] = await Promise.all([
      Promise.all(ids.map((id) => api.pluginStorage.getItem(CLIP_PREFIX + id).catch(() => null))),
      Promise.all(transIds.map((id) => api.pluginStorage.getItem(TRANS_PREFIX + id).catch(() => null))),
    ]);
    ids.forEach((id, i) => state.bodies.set(id, typeof results[i] === 'string' ? results[i] : ''));
    transIds.forEach((id, i) => {
      const val = typeof transResults[i] === 'string' ? transResults[i] : '';
      if (val) state.translations.set(id, val);
    });
    state.bodiesLoaded = true;
  }

  const saveIndex = () => enqueue(() => api.pluginStorage.setItem(INDEX_KEY, JSON.stringify(state.index)));
  const saveSettings = () => enqueue(() => api.pluginStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings)));
  const saveBody = (id, text) => enqueue(() => api.pluginStorage.setItem(CLIP_PREFIX + id, text));
  const removeBody = (id) => enqueue(() => api.pluginStorage.removeItem(CLIP_PREFIX + id));
  const saveTrans = (id, text) => enqueue(() => api.pluginStorage.setItem(TRANS_PREFIX + id, text));
  const removeTrans = (id) => enqueue(() => api.pluginStorage.removeItem(TRANS_PREFIX + id));

  // ───────────────────────── 폴더 ─────────────────────────
  const folderById = (id) => state.index.folders.find((f) => f.id === id) || null;
  const childFolders = (parentId) => state.index.folders
    .filter((f) => (f.parentId || null) === parentId)
    .sort((a, b) => a.name.localeCompare(b.name, 'ko'));

  function folderPath(id) {
    const names = [];
    let cur = folderById(id);
    let guard = 0;
    while (cur && guard++ < 100) {
      names.unshift(cur.name);
      cur = cur.parentId ? folderById(cur.parentId) : null;
    }
    return names.join(' / ');
  }

  function descendantIds(id) {
    const out = new Set([id]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const f of state.index.folders) {
        if (f.parentId && out.has(f.parentId) && !out.has(f.id)) { out.add(f.id); changed = true; }
      }
    }
    return out;
  }

  // 폴더 선택용 <option> 목록 (트리 들여쓰기)
  function folderOptions(selectedId, excludeIds = new Set(), rootLabel = '미분류') {
    const opts = [`<option value="">${esc(rootLabel)}</option>`];
    const walk = (parentId, depth) => {
      for (const f of childFolders(parentId)) {
        if (excludeIds.has(f.id)) continue;
        opts.push(`<option value="${esc(f.id)}"${f.id === selectedId ? ' selected' : ''}>${'　'.repeat(depth)}${esc(f.name)}</option>`);
        walk(f.id, depth + 1);
      }
    };
    walk(null, 0);
    return opts.join('');
  }

  const realFolder = (id) => (id && !id.startsWith('__') && folderById(id) ? id : '');

  async function createFolder(parentId) {
    const raw = await askInput('새 폴더', parentId ? `"${folderPath(parentId)}" 안에 만듭니다.` : '', '', { placeholder: '폴더 이름' });
    const name = (raw || '').trim();
    if (!name) return;
    state.index.folders.push({ id: makeId(), name, parentId: parentId || null });
    if (parentId) state.collapsed.delete(parentId);
    saveIndex();
    render();
  }

  async function renameFolder(id) {
    const f = folderById(id);
    if (!f) return;
    const name = ((await askInput('폴더 이름 변경', '', f.name)) || '').trim();
    if (!name || name === f.name) return;
    f.name = name;
    saveIndex();
    render();
  }

  async function deleteFolder(id) {
    const f = folderById(id);
    if (!f) return;
    const subCount = descendantIds(id).size - 1;
    const direct = Object.values(state.index.clips).filter((c) => c.folderId === id).length;
    const ok = await askConfirm(
      `"${f.name}" 폴더 삭제`,
      `하위 폴더 ${subCount}개와 이 폴더의 스크랩 ${direct}개는 한 단계 위로 옮겨집니다.\n스크랩 자체는 지워지지 않습니다.`,
      '삭제', true,
    );
    if (!ok) return;
    const parent = f.parentId || null;
    for (const c of Object.values(state.index.clips)) if (c.folderId === id) c.folderId = parent;
    for (const sf of state.index.folders) if (sf.parentId === id) sf.parentId = parent;
    state.index.folders = state.index.folders.filter((x) => x.id !== id);
    if (state.folder === id) state.folder = parent || ROOT_ALL;
    if (state.picker?.folderId === id) state.picker.folderId = parent || '';
    saveIndex();
    render();
  }

  async function moveFolder(id) {
    const f = folderById(id);
    if (!f) return;
    const val = await askSelect('폴더 이동', `"${f.name}"을(를) 어디로 옮길까요?`, folderOptions(f.parentId, descendantIds(id), '최상위'));
    if (val === null) return;
    f.parentId = val || null;
    saveIndex();
    render();
  }

  // ───────────────────────── 태그 ─────────────────────────
  function allTags() {
    const counts = new Map();
    for (const c of Object.values(state.index.clips)) for (const t of c.tags || []) counts.set(t, (counts.get(t) || 0) + 1);
    return Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0], 'ko'));
  }

  async function renameTag(tag) {
    const input = await askInput(`태그 "${tag}" 이름 변경`, '비우고 확인하면 모든 스크랩에서 이 태그를 지웁니다.', tag);
    if (input === null) return;
    const name = input.trim().replace(/[,#]/g, '');
    if (name === tag) return;
    if (!name) {
      const n = Object.values(state.index.clips).filter((c) => c.tags?.includes(tag)).length;
      if (!(await askConfirm('태그 삭제', `스크랩 ${n}개에서 "#${tag}" 태그를 지웁니다.`, '삭제', true))) return;
    }
    for (const c of Object.values(state.index.clips)) {
      if (!c.tags?.includes(tag)) continue;
      c.tags = c.tags.filter((t) => t !== tag);
      if (name && !c.tags.includes(name)) c.tags.push(name);
    }
    const wasOn = state.tagFilter.delete(tag);
    if (name && wasOn) state.tagFilter.add(name);
    saveIndex();
    render();
  }

  const tagChip = (t, extra = '') => `<span class="chip" style="--h:${tagHue(t)}"${extra}>${esc(t)}</span>`;

  // ───────────────────────── 스크랩 목록 ─────────────────────────
  function filteredClips() {
    let list = Object.values(state.index.clips);
    if (state.folder === ROOT_UNFILED) list = list.filter((c) => !c.folderId || !folderById(c.folderId));
    else if (state.folder !== ROOT_ALL) {
      const ids = descendantIds(state.folder);
      list = list.filter((c) => ids.has(c.folderId));
    }
    if (state.tagFilter.size) {
      const want = Array.from(state.tagFilter);
      list = list.filter((c) => {
        const tags = c.tags || [];
        return state.tagMode === 'and' ? want.every((t) => tags.includes(t)) : want.some((t) => tags.includes(t));
      });
    }
    const q = state.search.trim().toLowerCase();
    if (q) {
      list = list.filter((c) => [c.title, c.memo, c.source?.charName, c.source?.chatName, state.bodies.get(c.id), state.translations.get(c.id)]
        .some((v) => String(v || '').toLowerCase().includes(q)));
    }
    const sorters = {
      new: (a, b) => b.savedAt - a.savedAt,
      old: (a, b) => a.savedAt - b.savedAt,
      char: (a, b) => String(a.source?.charName || '').localeCompare(String(b.source?.charName || ''), 'ko') || (a.source?.messageTime || 0) - (b.source?.messageTime || 0),
      title: (a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'ko'),
    };
    return list.sort(sorters[state.sort] || sorters.new);
  }

  function folderCount(id) {
    const ids = descendantIds(id);
    return Object.values(state.index.clips).filter((c) => ids.has(c.folderId)).length;
  }

  // ───────────────────────── 번역 캐시 조회 ─────────────────────────
  function stripHtmlAndMarkdownForMatch(text, stripThoughts = true) {
    let s = String(text ?? '');
    s = s.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ');
    s = s.replace(/<risu-style\b[^>]*>[\s\S]*?<\/risu-style>/gi, ' ');
    s = s.replace(/<style-data\b[^>]*>(?:<\/style-data>)?/gi, ' ');
    if (stripThoughts) {
      s = s.replace(/<Thoughts>[\s\S]*?<\/Thoughts>/gi, ' ');
      s = s.replace(/<Thought>[\s\S]*?<\/Thought>/gi, ' ');
      s = s.replace(/<details>\s*<summary>[^<]*<\/summary>[\s\S]*?<\/details>/gi, ' ');
    }
    s = s.replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, ' ');
    s = s.replace(/<[^>]+>/g, ' ');
    s = s
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#0*39;|&apos;|&#x0*27;/gi, "'")
      .replace(/&nbsp;/gi, ' ');
    s = s.replace(/[*_~`#>|\\]+/g, ' ');
    return s.replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function extractPlainTextRuns(text, maxRunLength = 0) {
    const stripped = String(text ?? '')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '\n')
      .replace(/<Thoughts>[\s\S]*?<\/Thoughts>/gi, '\n')
      .replace(/<Thought>[\s\S]*?<\/Thought>/gi, '\n')
      .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '\n')
      .replace(/\{\{[\s\S]*?\}\}/g, '\n')
      .replace(/<[^>]+>/g, '\n');

    const collectRuns = (source, splitRe) => source
      .split(splitRe)
      .map((part) => part.trim())
      .filter(Boolean);

    const strictRuns = collectRuns(stripped, /[\r\n*_~`#[\]>\\|&<>"'“”‘’]+/);
    let runs = strictRuns;
    if (!runs.some((run) => run.length >= 12)) {
      const looseRuns = collectRuns(stripped, /[\r\n*_~`#[\]>\\|&<>]+/);
      runs = [...strictRuns, ...looseRuns];
    }
    if (!runs.length) {
      runs = collectRuns(String(text ?? '').replace(/<[^>]+>/g, '\n'), /[\r\n*_~`#[\]>\\|&<>"'“”‘’]+/);
    }

    const unique = [];
    const seen = new Set();
    for (const run of runs) {
      const clipped = maxRunLength > 0 && run.length > maxRunLength ? run.slice(0, maxRunLength).trim() : run;
      if (!clipped || seen.has(clipped)) continue;
      seen.add(clipped);
      unique.push(clipped);
    }
    return unique;
  }

  function extractCacheSearchAnchors(text, maxCount = 3, maxRunLength = 64) {
    const unique = extractPlainTextRuns(text, maxRunLength);
    const preferred = unique.filter((r) => r.length >= 16).sort((a, b) => b.length - a.length);
    const medium = unique.filter((r) => r.length >= 8 && r.length < 16).sort((a, b) => b.length - a.length);
    const tiny = unique.filter((r) => r.length >= 4 && r.length < 8).sort((a, b) => b.length - a.length);
    const ordered = [...preferred, ...medium, ...tiny];

    const picked = [];
    for (const candidate of ordered) {
      if (picked.some((existing) => existing.includes(candidate) || candidate.includes(existing))) continue;
      picked.push(candidate);
      if (picked.length >= maxCount) break;
    }
    if (!picked.length && unique.length) {
      picked.push(unique.slice().sort((a, b) => b.length - a.length)[0]);
    }
    return picked;
  }

  function scoreTranslationCacheCandidate(baseText, candidateKey) {
    if (typeof candidateKey !== 'string' || !candidateKey) return 0;
    const msgFull = stripHtmlAndMarkdownForMatch(baseText, false);
    const keyFull = stripHtmlAndMarkdownForMatch(candidateKey, false);
    if (msgFull && msgFull === keyFull) return 1000;

    const msgBody = stripHtmlAndMarkdownForMatch(baseText, true);
    const keyBody = stripHtmlAndMarkdownForMatch(candidateKey, true);
    if (msgBody && msgBody === keyBody) return 950;

    const a = msgBody || msgFull;
    const b = keyBody || keyFull;
    if (!a || !b) return 0;

    const ratio = Math.min(a.length, b.length) / Math.max(a.length, b.length);
    if (b.includes(a) && (a.length >= 12 || ratio >= 0.65) && ratio >= 0.35) {
      return 700 + Math.round(ratio * 200);
    }
    if (a.includes(b) && (b.length >= 20 || ratio >= 0.65) && ratio >= 0.2) {
      return 650 + Math.round(ratio * 200);
    }

    const runs = extractCacheSearchAnchors(baseText, 12, 0)
      .map((r) => r.replace(/\s+/g, ' ').trim().toLowerCase())
      .filter((r) => r.length >= 8);
    if (!runs.length) return 0;

    let totalChars = 0;
    let matchedChars = 0;
    for (const run of runs) {
      totalChars += run.length;
      if (b.includes(run)) matchedChars += run.length;
    }
    const msgCoverage = totalChars > 0 ? matchedChars / totalChars : 0;
    const keyCoverage = Math.min(1, matchedChars / b.length);

    if ((matchedChars >= 24 || matchedChars === totalChars) && msgCoverage >= 0.65 && keyCoverage >= 0.35 && b.length <= Math.max(a.length * 2.5 + 200, 260)) {
      return 400 + Math.round(msgCoverage * 200) + Math.round(ratio * 100);
    }
    if (matchedChars >= 32 && keyCoverage >= 0.55 && a.length >= b.length * 0.5) {
      return 400 + Math.round(keyCoverage * 200) + Math.round(ratio * 100);
    }
    return 0;
  }

  async function lookupPickerItemTranslation(it) {
    const rawText = String(it?.text ?? '');
    if (!rawText.trim()) return { found: false, text: null };

    const exactCandidates = [];
    const addCandidate = (value) => {
      if (typeof value !== 'string' || !value) return;
      if (!exactCandidates.includes(value)) exactCandidates.push(value);
    };

    const isFirst = it.index === -1;
    let baseText = rawText;
    if ((isFirst || baseText.includes('{{')) && typeof api.parseRisuChat === 'function') {
      try {
        const chatRole = isFirst ? 'assistant' : (it.role === 'user' ? 'user' : 'char');
        const parsed = await api.parseRisuChat(baseText, {
          messageIndex: isFirst ? -1 : it.index,
          role: chatRole,
          cbsConditions: { firstmsg: isFirst, chatRole },
          runVar: false,
          rmVar: true,
          processRegex: false,
        });
        if (typeof parsed === 'string' && parsed) {
          baseText = parsed;
          addCandidate(parsed);
        }
      } catch (e) {
        console.warn(TAG, '메시지 CBS 해석 건너뜀:', e);
      }
    }

    addCandidate(rawText);
    addCandidate(baseText.trim());
    addCandidate(rawText.trim());

    const hasGet = typeof api.getTranslationCache === 'function';
    const hasSearch = typeof api.searchTranslationCache === 'function';
    if (!hasGet && !hasSearch) {
      throw new Error('번역 캐시 API를 지원하지 않는 RisuAI 버전입니다.');
    }

    let apiWorked = false;
    let lastError = null;

    if (hasGet) {
      for (const key of exactCandidates) {
        try {
          const cached = await api.getTranslationCache(key);
          apiWorked = true;
          if (typeof cached === 'string' && cached.trim().length > 0) {
            return { found: true, text: cached };
          }
        } catch (e) {
          console.warn(TAG, 'getTranslationCache 오류:', e);
          lastError = e;
          break;
        }
      }
    }

    if (hasSearch) {
      const anchors = extractCacheSearchAnchors(baseText, 3);
      const baseLen = stripHtmlAndMarkdownForMatch(baseText, true).length || baseText.length;
      for (const anchor of anchors) {
        let results;
        try {
          results = await api.searchTranslationCache(anchor);
          apiWorked = true;
        } catch (e) {
          console.warn(TAG, 'searchTranslationCache 오류:', e);
          lastError = e;
          break;
        }
        if (!Array.isArray(results) || !results.length) continue;
        let best = null;
        for (const item of results) {
          if (!item || typeof item.value !== 'string' || !item.value.trim()) continue;
          const score = scoreTranslationCacheCandidate(baseText, item.key);
          if (score <= 0) continue;
          const diff = Math.abs((stripHtmlAndMarkdownForMatch(item.key, true).length || item.key.length) - baseLen);
          if (!best || score > best.score || (score === best.score && diff < best.diff)) {
            best = { value: item.value, score, diff };
          }
        }
        if (best) return { found: true, text: best.value };
      }
    }

    if (!apiWorked && lastError) {
      throw new Error('번역 캐시 조회 실패: ' + (lastError?.message || String(lastError)));
    }
    return { found: false, text: null };
  }

  function getPickerTransState(p, key) {
    if (!p?.transMap) return { status: 'idle', text: null, showingTranslated: false };
    let st = p.transMap.get(key);
    if (!st) {
      st = { status: 'idle', text: null, showingTranslated: false };
      p.transMap.set(key, st);
    }
    return st;
  }

  function describePickerTransBtn(st) {
    if (st.status === 'loading') return { label: '조회 중', disabled: true, title: '번역 캐시를 조회하는 중입니다.' };
    if (st.status === 'missing') return { label: '캐시 없음', disabled: true, title: '저장된 번역 캐시가 없습니다.' };
    if (st.showingTranslated) return { label: '원문', disabled: false, title: '원문으로 전환' };
    return { label: '번역', disabled: false, title: '번역 캐시로 전환' };
  }

  async function togglePickerItemTranslation(key) {
    const p = state.picker;
    if (!p?.items) return;
    const it = p.items.find((x) => x.key === key);
    if (!it) return;
    const st = getPickerTransState(p, key);
    if (st.status === 'loading' || st.status === 'missing') return;
    if (st.status === 'found') {
      st.showingTranslated = !st.showingTranslated;
      render();
      return;
    }
    st.status = 'loading';
    render();
    try {
      const res = await lookupPickerItemTranslation(it);
      if (state.picker !== p) return;
      if (res.found) {
        st.status = 'found';
        st.text = res.text;
        st.showingTranslated = true;
      } else {
        st.status = 'missing';
        st.text = null;
        st.showingTranslated = false;
      }
    } catch (e) {
      console.error(TAG, '번역 캐시 조회 실패', e);
      if (state.picker !== p) return;
      st.status = 'error';
      st.showingTranslated = false;
      toast(e?.message || '번역 캐시 조회에 실패했습니다.', 'error');
    }
    render();
  }

  // ───────────────────────── 현재 채팅 읽기 ─────────────────────────
  async function loadCurrentChat() {
    const charIdx = await api.getCurrentCharacterIndex();
    const chatIdx = await api.getCurrentChatIndex();
    if (!Number.isInteger(charIdx) || charIdx < 0 || !Number.isInteger(chatIdx) || chatIdx < 0) {
      throw new Error('열려 있는 채팅이 없습니다.');
    }
    const [character, chat] = await Promise.all([
      api.getCharacterFromIndex(charIdx),
      api.getChatFromIndex(charIdx, chatIdx),
    ]);
    if (!chat || !Array.isArray(chat.message)) throw new Error('채팅 데이터를 읽지 못했습니다.');

    const charName = character?.name || '(이름 없음)';
    const chatName = chat.name || `채팅 ${chatIdx + 1}`;
    const chatKey = chat.id || `${character?.chaId || charIdx}:${chatIdx}`;
    const items = [];

    // 첫 메시지 (채팅 배열에는 들어 있지 않음)
    let first = '';
    if (character && character.type !== 'group') {
      const fm = Number.isInteger(chat.fmIndex) ? chat.fmIndex : -1;
      first = fm >= 0 && Array.isArray(character.alternateGreetings) ? character.alternateGreetings[fm] : character.firstMessage;
    }
    if (typeof first === 'string' && first.trim()) {
      items.push({ key: 'first', index: -1, role: 'char', text: first, time: 0, label: '첫 메시지' });
    }

    chat.message.forEach((m, i) => {
      if (!m || typeof m.data !== 'string') return;
      items.push({
        key: m.chatId || `${m.time || 0}:${i}`,
        index: i,
        role: m.role === 'user' ? 'user' : 'char',
        text: m.data,
        time: m.time || 0,
        label: `#${i + 1}`,
      });
    });

    return { charName, chatName, chaId: character?.chaId || '', chatKey, items };
  }

  function savedKeysFor(chatKey) {
    const set = new Set();
    for (const c of Object.values(state.index.clips)) if (c.source?.chatKey === chatKey) set.add(c.source.messageKey);
    return set;
  }

  async function reloadChat() {
    const prev = state.picker && !state.picker.error && !state.picker.loading ? state.picker : null;
    state.picker = { loading: true };
    render();
    try {
      const data = await loadCurrentChat();
      const sameChat = prev && prev.chatKey === data.chatKey;
      state.picker = {
        ...data,
        selected: sameChat ? new Set([...prev.selected].filter((k) => data.items.some((it) => it.key === k))) : new Set(),
        transMap: new Map(),
        showUser: prev ? prev.showUser : false,
        folderId: prev ? realFolder(prev.folderId) : realFolder(state.folder),
        tags: prev ? prev.tags : '',
      };
    } catch (e) {
      state.picker = { error: String(e?.message || e) };
    }
    render();
  }

  async function saveFromPicker() {
    const p = state.picker;
    if (!p?.selected?.size || p.saving) return p?.saving ? undefined : toast('저장할 메시지를 골라 주세요.', 'error');
    const tags = parseTags(p.tags);
    const chosen = p.items.filter((it) => p.selected.has(it.key));
    const folderId = p.folderId || null;
    const { charName, chaId, chatName, chatKey } = p;
    let cap = null;
    const transByKey = new Map();
    p.saving = true;
    render();
    try {
      if (state.settings.captureHtml) {
        try {
          cap = await captureScreen(p, chosen);
        } catch (e) {
          console.error(TAG, '화면 저장 실패', e);
          cap = { map: new Map(), failed: '화면을 가져오지 못해 원문만 저장했습니다.' };
        }
        const allImages = new Map();
        for (const v of cap.map.values()) for (const [k, u] of v.images) allImages.set(k, u);
        storeAssets(cap.cssKey, cap.css, allImages);
      }
      for (const it of chosen) {
        const cachedState = p.transMap?.get(it.key);
        if (cachedState?.status === 'found' && cachedState.text) {
          transByKey.set(it.key, cachedState.text);
          continue;
        }
        if (cachedState?.status === 'missing') continue;
        try {
          const res = await lookupPickerItemTranslation(it);
          if (res.found && res.text) {
            transByKey.set(it.key, res.text);
            if (p.transMap) p.transMap.set(it.key, { status: 'found', text: res.text, showingTranslated: cachedState?.showingTranslated || false });
          } else if (p.transMap && (!cachedState || cachedState.status === 'idle')) {
            p.transMap.set(it.key, { status: 'missing', text: null, showingTranslated: false });
          }
        } catch (e) {
          console.warn(TAG, '번역 캐시 저장 건너뜀:', e);
        }
      }
    } finally {
      p.saving = false;
    }
    const now = Date.now();
    let n = 0;
    let withHtml = 0;
    let withTrans = 0;
    for (const it of chosen) {
      const id = makeId();
      state.index.clips[id] = {
        id,
        title: '',
        role: it.role,
        savedAt: now + n,
        folderId,
        tags: [...tags],
        memo: '',
        source: {
          charName,
          chaId,
          chatName,
          chatKey,
          messageKey: it.key,
          messageIndex: it.index,
          messageTime: it.time,
        },
      };
      state.bodies.set(id, it.text);
      saveBody(id, it.text);
      const transText = transByKey.get(it.key);
      if (typeof transText === 'string' && transText.trim()) {
        state.index.clips[id].hasTrans = true;
        state.translations.set(id, transText);
        saveTrans(id, transText);
        withTrans++;
      }
      const captured = cap?.map.get(it.index);
      if (captured) {
        const clip = state.index.clips[id];
        clip.hasHtml = true;
        if (cap.cssKey) clip.cssKey = cap.cssKey;
        if (captured.images.size) clip.imgKeys = [...captured.images.keys()];
        htmlCache.set(id, captured.html);
        saveHtml(id, captured.html);
        withHtml++;
      }
      n++;
    }
    await saveIndex();
    p.selected.clear();
    const extras = [];
    if (cap && !cap.failed) extras.push(withHtml < n ? `화면 ${withHtml}개` : '화면 포함');
    if (withTrans) extras.push(`번역 ${withTrans}개`);
    const suffix = extras.length ? ` (${extras.join(' · ')})` : '';
    if (cap?.failed) toast(`${n}개를 스크랩했습니다.${withTrans ? ` (번역 ${withTrans}개)` : ''} ${cap.failed}`, 'error');
    else toast(`${n}개를 스크랩했습니다.${suffix}`, 'success');
    render();
  }


  // ───────────────────────── 화면 HTML (선택 기능) ─────────────────────────
  // 리수 채팅 화면에 그려진 결과(디스플레이 정규식·CSS 적용 후)를 함께 저장한다.
  // 가져온 HTML은 신뢰하지 않는다: 스크립트·이벤트 속성·링크·외부 리소스를 모두 걷어낸 뒤 Shadow DOM에만 그린다.
  const htmlCache = new Map();   // clipId → 정리된 HTML
  const cssCache = new Map();    // cssKey → 정리된 CSS
  const imgCache = new Map();    // 이미지 해시 → data URI
  const canCompress = typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';

  function bytesToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  async function packText(text) {
    if (!canCompress) return text;
    try {
      const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
      return PACK_PREFIX + bytesToBase64(new Uint8Array(await new Response(stream).arrayBuffer()));
    } catch {
      return text;
    }
  }
  async function unpackText(value) {
    if (typeof value !== 'string') return '';
    if (!value.startsWith(PACK_PREFIX)) return value;
    const stream = new Blob([base64ToBytes(value.slice(PACK_PREFIX.length))]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(stream).text();
  }
  async function hashText(text) {
    try {
      const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
      return Array.from(new Uint8Array(d).slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
    } catch {
      // 보안 컨텍스트가 아니어서 subtle을 못 쓰면 FNV-1a 두 갈래로 대신한다
      let h1 = 0x811c9dc5;
      let h2 = 0x01000193;
      for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
        h2 = Math.imul(h2 ^ c, 2246822519) >>> 0;
      }
      return 'f' + h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0') + text.length.toString(16);
    }
  }

  const saveHtml = (id, html) => enqueue(async () => api.pluginStorage.setItem(HTML_PREFIX + id, await packText(html)));
  const removeHtml = (id) => enqueue(() => api.pluginStorage.removeItem(HTML_PREFIX + id));
  const saveCss = (key, css) => enqueue(async () => api.pluginStorage.setItem(CSS_PREFIX + key, await packText(css)));
  const removeCss = (key) => enqueue(() => api.pluginStorage.removeItem(CSS_PREFIX + key));
  const saveImg = (key, url) => enqueue(async () => api.pluginStorage.setItem(IMG_PREFIX + key, await packText(url)));
  const removeImg = (key) => enqueue(() => api.pluginStorage.removeItem(IMG_PREFIX + key));
  const cssInUse = (key) => Object.values(state.index.clips).some((c) => c.cssKey === key);
  const imgInUse = (key) => Object.values(state.index.clips).some((c) => c.imgKeys?.includes(key));
  const isDataImage = (v) => typeof v === 'string' && /^data:image\//i.test(v) && v.length <= MAX_IMAGE_BYTES * 1.4;

  async function loadHtml(id) {
    if (htmlCache.has(id)) return htmlCache.get(id);
    let html = '';
    try { html = await unpackText(await api.pluginStorage.getItem(HTML_PREFIX + id)); } catch (e) { console.error(TAG, '화면 HTML을 읽지 못했습니다.', e); }
    htmlCache.set(id, html);
    return html;
  }
  async function loadCss(key) {
    if (!key) return '';
    if (cssCache.has(key)) return cssCache.get(key);
    let css = '';
    try { css = await unpackText(await api.pluginStorage.getItem(CSS_PREFIX + key)); } catch (e) { console.error(TAG, 'CSS를 읽지 못했습니다.', e); }
    cssCache.set(key, css);
    return css;
  }
  async function loadImg(key) {
    if (imgCache.has(key)) return imgCache.get(key);
    let url = '';
    try { url = await unpackText(await api.pluginStorage.getItem(IMG_PREFIX + key)); } catch (e) { console.error(TAG, '이미지를 읽지 못했습니다.', e); }
    if (!isDataImage(url)) url = '';
    imgCache.set(key, url);
    return url;
  }

  // 새로 생긴 CSS·이미지만 저장한다 (같은 해시가 이미 있으면 건너뜀). 스크랩에 키를 붙이기 전에 부른다.
  function storeAssets(cssKey, css, images) {
    if (cssKey && css) {
      if (!cssInUse(cssKey) && !cssCache.has(cssKey)) saveCss(cssKey, css);
      cssCache.set(cssKey, css);
    }
    for (const [key, url] of images || []) {
      if (!imgInUse(key) && !imgCache.has(key)) saveImg(key, url);
      imgCache.set(key, url);
    }
  }
  // 어느 스크랩도 쓰지 않게 된 CSS·이미지를 지운다. 스크랩에서 키를 뗀 뒤에 부른다.
  function gcAssets(cssKeys, imgKeys) {
    for (const key of new Set(cssKeys)) {
      if (!key || cssInUse(key)) continue;
      removeCss(key);
      cssCache.delete(key);
    }
    for (const key of new Set(imgKeys)) {
      if (!key || imgInUse(key)) continue;
      removeImg(key);
      imgCache.delete(key);
    }
  }

  // CSS 정리: 외부로 나가는 요청(@import, data:image가 아닌 url())을 막는다
  function cleanCss(css) {
    return String(css || '')
      .replace(/@import[^;]*;?/gi, '')
      .replace(/url\(\s*(['"]?)([\s\S]*?)\1\s*\)/gi, (m, q, u) => (/^data:image\//i.test(u.trim()) ? m : 'none'))
      .replace(/image-set\s*\(/gi, 'x-image-set(')
      .replace(/expression\s*\(/gi, 'x-expression(')
      .replace(/-moz-binding/gi, 'x-moz-binding')
      .replace(/behavior\s*:/gi, 'x-behavior:');
  }

  // 화면 표시 전에 반드시 거치는 정리. 저장할 때와 보여줄 때 두 번 적용한다.
  const DROP_SELECTOR = [
    'script', 'iframe', 'frame', 'frameset', 'embed', 'object', 'applet', 'portal', 'link', 'meta', 'base',
    'form', 'input', 'textarea', 'select', 'option', 'button', 'noscript', 'template', 'title',
    'video', 'audio', 'source', 'track', 'animate', 'set', 'animateMotion', 'animateTransform',
    'dialog:not([open])', '[popover]', '[risu-ctrl]',
  ].join(',');
  const URL_ATTRS = new Set(['href', 'xlink:href', 'src', 'srcset', 'action', 'formaction', 'poster', 'background', 'data', 'codebase', 'dynsrc', 'lowsrc', 'ping', 'longdesc', 'cite', 'usemap', 'manifest']);
  const IMG_REF_RE = /^osb-img:[0-9a-z]+$/i;

  function sanitizeTree(root) {
    root.querySelectorAll(DROP_SELECTOR).forEach((e) => e.remove());
    for (const el of [root, ...root.querySelectorAll('*')]) {
      const tag = el.localName.toLowerCase();
      for (const at of [...el.attributes]) {
        const n = at.name.toLowerCase();
        const v = (at.value || '').trim();
        if (n.startsWith('on') || n === 'srcdoc' || n === 'target' || n === 'is' || n === 'autofocus' || n === 'contenteditable') {
          el.removeAttribute(at.name);
          continue;
        }
        if (URL_ATTRS.has(n)) {
          // 링크 이동은 플러그인 창 자체를 바꾸므로 모두 막는다. SVG 내부 참조(#id)와 이미지(data URI·저장된 이미지 참조)만 남긴다
          const isImg = /^data:image\//i.test(v) || IMG_REF_RE.test(v);
          const keep = ((n === 'href' || n === 'xlink:href') && (v.startsWith('#') || (tag === 'image' && isImg)))
            || (n === 'src' && tag === 'img' && isImg);
          if (!keep) el.removeAttribute(at.name);
          continue;
        }
        if (n === 'style') {
          const st = cleanCss(at.value);
          if (st.trim()) el.setAttribute('style', st); else el.removeAttribute('style');
        }
      }
      if (tag === 'style') el.textContent = cleanCss(el.textContent);
    }
    return root;
  }

  function placeholderEl(doc, kind) {
    const span = doc.createElement('span');
    span.className = 'osb-ph';
    span.innerHTML = `${icon(kind === 'media' ? 'film' : 'image', 14)}<span>${kind === 'media' ? '미디어' : '이미지'}</span>`;
    return span;
  }

  function sniffMime(b) {
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e) return 'image/png';
    if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
    if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) return 'image/webp';
    if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return 'image/avif';
    if (b[0] === 0x3c) return 'image/svg+xml';
    return 'image/png';
  }
  function toBytes(v) {
    if (v instanceof Uint8Array) return v;
    if (v instanceof ArrayBuffer) return new Uint8Array(v);
    if (Array.isArray(v)) return Uint8Array.from(v);
    if (v && typeof v === 'object' && typeof v.length === 'number') return Uint8Array.from(Array.from(v));
    return null;
  }
  async function readAssetAsDataUrl(path) {
    try {
      const raw = await api.readImage(path);
      if (typeof raw === 'string') return /^data:image\//i.test(raw) && raw.length <= MAX_IMAGE_BYTES * 1.4 ? raw : null;
      const bytes = toBytes(raw);
      if (!bytes || !bytes.length || bytes.length > MAX_IMAGE_BYTES) return null;
      return `data:${sniffMime(bytes)};base64,${bytesToBase64(bytes)}`;
    } catch {
      return null;
    }
  }
  let inlayAllowed = null; // null: 아직 묻지 않음
  async function readInlayAsDataUrl(id) {
    if (!id) return null;
    if (inlayAllowed === null) inlayAllowed = await api.requestPluginPermission('inlay').catch(() => false);
    if (!inlayAllowed) return null;
    try {
      const asset = await api.readInlay(id);
      const data = asset?.data;
      if (asset?.type === 'image' && typeof data === 'string' && /^data:image\//i.test(data) && data.length <= MAX_IMAGE_BYTES * 1.4) return data;
    } catch { /* 읽기 실패 → 자리표시 */ }
    return null;
  }
  const hexDecode = (h) => {
    let out = '';
    for (let i = 0; i + 1 < h.length; i += 2) out += String.fromCharCode(parseInt(h.substr(i, 2), 16));
    return out;
  };
  // 리수 에셋 주소를 readImage 경로로 바꾼다. 외부 주소·blob: 등은 null (→ 자리표시)
  function assetPathFromSrc(src) {
    try {
      const clean = src.split(/[?#]/)[0];
      if (clean.includes('/api/asset/')) return hexDecode(clean.split('/api/asset/')[1]) || null;
      if (clean.includes('/sw/img/')) return hexDecode(clean.split('/sw/img/')[1]) || null;
      const rs = clean.match(/^https:\/\/sv\.risuai\.xyz\/rs\/(.+)$/);
      if (rs) return rs[1];
      if (clean.includes('asset.localhost') || clean.startsWith('asset://')) {
        const name = decodeURIComponent(clean).replace(/\\/g, '/').split('/').filter(Boolean).pop();
        return name ? 'assets/' + name : null;
      }
      if (/^\/?assets\//.test(clean)) return clean.replace(/^\//, '');
    } catch { /* 형식이 이상하면 자리표시 */ }
    return null;
  }
  async function resolveImageSrc(src, extImages) {
    if (!src) return null;
    if (src.startsWith(IMG_REF)) { // 가져오기 파일 안의 이미지 참조
      const url = extImages?.get(src.slice(IMG_REF.length));
      return isDataImage(url) ? url : null;
    }
    if (/^data:image\//i.test(src)) return isDataImage(src) ? src : null;
    const path = assetPathFromSrc(src);
    if (!path) return null;
    if (path.startsWith('inlay/')) return readInlayAsDataUrl(path.slice(6));
    return readAssetAsDataUrl(path);
  }
  async function memoized(memo, key, fn) {
    if (memo.has(key)) return memo.get(key);
    let v = null;
    try { v = await fn(); } catch { v = null; }
    memo.set(key, v);
    return v;
  }

  // 메시지 본문 HTML 정리
  // - 리수 조작 요소·주석·svelte 클래스 제거
  // - 이미지는 data URI로 읽은 뒤 해시 참조(osb-img:해시)로 바꾸고 실제 데이터는 images로 따로 돌려준다 (같은 그림은 한 번만 저장)
  // - 마지막에 보안 정리
  async function cleanCaptured(html, memo = new Map(), extImages = null) {
    const images = new Map();
    const doc = new DOMParser().parseFromString('<div id="osb-cap"></div>', 'text/html');
    const root = doc.getElementById('osb-cap');
    root.innerHTML = html; // DOMParser 문서는 화면이 없어 스크립트·이미지가 실행·로드되지 않는다
    const toRef = async (url) => {
      const key = await memoized(memo, 'hash:' + url, () => hashText(url));
      images.set(key, url);
      return IMG_REF + key;
    };

    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
    const comments = [];
    while (walker.nextNode()) comments.push(walker.currentNode);
    comments.forEach((n) => n.remove());

    root.querySelectorAll('button').forEach((b) => {
      if (b.querySelector('img,picture,svg,video,audio,[data-inlay-id]')) b.replaceWith(...b.childNodes); else b.remove();
    });
    root.querySelectorAll('video,audio').forEach((m) => m.replaceWith(placeholderEl(doc, 'media')));
    root.querySelectorAll('source,track').forEach((m) => m.remove());
    for (const el of [...root.querySelectorAll('[data-inlay-id]')]) {
      if (!el.isConnected) continue;
      const id = el.getAttribute('data-inlay-id');
      const url = await memoized(memo, 'inlay:' + id, () => readInlayAsDataUrl(id));
      if (url) {
        const img = doc.createElement('img');
        img.setAttribute('src', await toRef(url));
        img.setAttribute('alt', '');
        el.replaceWith(img);
      } else {
        el.replaceWith(placeholderEl(doc, 'image'));
      }
    }
    for (const img of [...root.querySelectorAll('img')]) {
      ['srcset', 'sizes', 'loading', 'decoding'].forEach((a) => img.removeAttribute(a));
      for (const c of [...img.classList]) if (c.startsWith('root-loaded-image')) img.classList.remove(c);
      const src = (img.getAttribute('src') || '').trim();
      if (src.startsWith(IMG_REF) && images.has(src.slice(IMG_REF.length))) continue; // 위 인레이 처리에서 이미 바꾼 이미지
      const url = await memoized(memo, 'src:' + src, () => resolveImageSrc(src, extImages));
      if (url) img.setAttribute('src', await toRef(url)); else img.replaceWith(placeholderEl(doc, 'image'));
    }
    for (const im of [...root.querySelectorAll('image')]) { // SVG <image>
      const src = (im.getAttribute('href') || im.getAttribute('xlink:href') || '').trim();
      const url = await memoized(memo, 'src:' + src, () => resolveImageSrc(src, extImages));
      im.removeAttribute('xlink:href');
      if (url) im.setAttribute('href', await toRef(url)); else im.remove();
    }
    for (const el of root.querySelectorAll('[class]')) {
      for (const c of [...el.classList]) if (/^svelte-[a-z0-9]+$/i.test(c)) el.classList.remove(c);
      if (!el.classList.length) el.removeAttribute('class');
    }
    sanitizeTree(root);
    for (const el of root.querySelectorAll('[style]')) if (!el.getAttribute('style').trim()) el.removeAttribute('style');
    return { html: root.innerHTML, images };
  }

  // ── CSS 줄이기: 저장하는 메시지에 실제로 걸리는 규칙만 남긴다 ──
  const DYNAMIC_PSEUDO = /::?(?:hover|focus-within|focus-visible|focus|active|visited|any-link|link|target|checked|disabled|enabled|indeterminate|placeholder-shown|default|valid|invalid|required|optional|read-only|read-write|before|after|first-letter|first-line|marker|placeholder|selection|backdrop|file-selector-button|cue|part\([^)]*\)|slotted\([^)]*\))/gi;
  function splitSelectors(text) {
    const out = [];
    let depth = 0;
    let quote = null;
    let cur = '';
    for (const ch of text) {
      if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
      if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
      if (ch === '(' || ch === '[') depth++;
      else if ((ch === ')' || ch === ']') && depth > 0) depth--;
      if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
    }
    out.push(cur);
    return out;
  }
  function selectorMatches(doc, sel) {
    const s = sel.trim();
    if (!s) return false;
    if (/:host\b/i.test(s)) return true; // 변수 정의(:root → :host)는 항상 남긴다
    const simple = s.replace(DYNAMIC_PSEUDO, '').trim();
    try {
      return !!doc.querySelector(simple || '*');
    } catch {
      return true; // 해석하지 못하는 선택자는 안전하게 남긴다
    }
  }
  function pruneCss(css, htmlList) {
    if (!css || typeof CSSStyleSheet !== 'function') return css;
    let sheet;
    try {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
    } catch {
      return css;
    }
    const doc = new DOMParser().parseFromString('<body></body>', 'text/html');
    for (const h of htmlList) {
      const w = doc.createElement('div');
      w.className = 'chattext prose';
      w.innerHTML = h;
      doc.body.appendChild(w);
    }
    const deferred = []; // @keyframes·@font-face·@property: 쓰일 때만 남긴다
    const walk = (rules) => {
      const out = [];
      for (const r of rules) {
        if (r.type === 1) { // 일반 규칙
          if (splitSelectors(r.selectorText).some((sel) => selectorMatches(doc, sel))) out.push(r.cssText);
        } else if (r.type === 7 || r.type === 5 || r.constructor?.name === 'CSSPropertyRule') {
          deferred.push(r);
        } else if (r.cssRules) { // @media·@supports·@container·@layer { }
          const inner = walk(r.cssRules);
          if (inner.length) {
            const t = r.cssText;
            out.push(`${t.slice(0, t.indexOf('{')).trim()}{${inner.join('\n')}}`);
          }
        } else if (r.type === 10 || r.constructor?.name === 'CSSLayerStatementRule') {
          out.push(r.cssText);
        } // @page 등 나머지는 버린다
      }
      return out;
    };
    let text = walk(sheet.cssRules).join('\n');
    const hay = text + '\n' + htmlList.join('\n');
    for (const r of deferred) {
      let name = '';
      if (r.type === 7) name = r.name;
      else if (r.type === 5) name = (r.style.getPropertyValue('font-family') || '').replace(/['"]/g, '').trim();
      else name = r.name || '';
      if (name && hay.includes(name)) text += '\n' + r.cssText;
    }
    return text;
  }

  // 리수 화면에 있는 <style>을 모아 정리 (캐릭터·모듈·정규식 CSS). 메시지 안에 든 <style>은 HTML에 이미 있으므로 뺀다
  async function captureStyles(rootDoc, skip) {
    const parts = new Set();
    try {
      const list = await rootDoc.querySelectorAll('body style');
      const n = Math.min(await list.length(), 300);
      for (let i = 0; i < n; i++) {
        const el = await list.at(i);
        const t = ((el ? await el.textContent() : '') || '').trim();
        if (t && !skip.has(t)) parts.add(t);
      }
    } catch (e) {
      console.warn(TAG, '스타일을 읽지 못했습니다.', e);
    }
    return cleanCss([...parts].join('\n'))
      .replace(/\.root-loaded-image[^{]*\{[^}]*\}/g, '')
      .replace(/:root\b/g, ':host');
  }

  // 고른 메시지들의 화면 HTML을 한 번에 가져온다
  async function captureScreen(p, items) {
    const out = { map: new Map(), css: '', cssKey: null, failed: '' };
    const ok = await api.requestPluginPermission('mainDom').catch(() => false);
    if (!ok) { out.failed = '화면 접근 권한이 없어 원문만 저장했습니다.'; return out; }
    let cur = null;
    try { cur = await loadCurrentChat(); } catch { /* 아래에서 처리 */ }
    if (!cur || cur.chatKey !== p.chatKey) { out.failed = '열린 채팅이 바뀌어 화면 저장을 건너뛰었습니다. 패널을 ⟳로 다시 읽어 주세요.'; return out; }
    const rootDoc = await api.getRootDocument();
    if (!rootDoc) { out.failed = '리수 화면을 읽지 못해 원문만 저장했습니다.'; return out; }
    let html = '';
    const screen = await rootDoc.querySelector('.default-chat-screen');
    if (screen) html = await screen.getInnerHTML();
    if (!html) { // 다른 채팅 화면 테마일 때
      const body = await rootDoc.querySelector('body');
      html = body ? await body.getInnerHTML() : '';
    }
    if (!html) { out.failed = '리수 채팅 화면을 찾지 못해 원문만 저장했습니다.'; return out; }
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const want = new Set(items.filter((it) => it.index >= 0).map((it) => it.index));
    const memo = new Map();
    for (const el of doc.querySelectorAll('.risu-chat[data-chat-index]')) {
      const idx = parseInt(el.getAttribute('data-chat-index'), 10);
      if (!want.has(idx) || out.map.has(idx)) continue;
      const body = el.querySelector('.chattext') || el.querySelector('.prose');
      if (!body) continue;
      const cleaned = await cleanCaptured(body.innerHTML, memo);
      if (cleaned.html.trim()) out.map.set(idx, cleaned);
    }
    if (out.map.size) {
      const inMessage = new Set([...doc.querySelectorAll('.chattext style, .prose style')].map((st) => (st.textContent || '').trim()));
      const css = await captureStyles(rootDoc, inMessage);
      out.css = pruneCss(css, [...out.map.values()].map((v) => v.html)).slice(0, MAX_CSS_CHARS);
      if (out.css.trim()) out.cssKey = await hashText(out.css); else out.css = '';
    }
    return out;
  }

  // 화면 보기용 기본 스타일 (Shadow DOM 안)
  const HTML_BASE_CSS = `
    :host{display:block;color:inherit}
    .chattext{font-size:15.5px;line-height:1.8;word-break:break-word;overflow-wrap:anywhere}
    .chattext p{margin:0 0 1em}
    .chattext img,.chattext svg,.chattext canvas{max-width:100%;height:auto}
    .chattext table{border-collapse:collapse;max-width:100%}
    .chattext th,.chattext td{border:1px solid rgba(127,127,127,.35);padding:4px 8px}
    .chattext pre{white-space:pre-wrap}
    .chattext blockquote{margin:0 0 1em;padding-left:12px;border-left:3px solid rgba(127,127,127,.4)}
    .chattext a{color:inherit;text-decoration:underline;cursor:default}
    /* 리수는 따옴표 대사를 <mark risu-mark="quote1|2">로 감싼다. 리수 앱 CSS(head)는 가져오지 않으므로 기본 형광펜 배경을 지운다 */
    .chattext mark{background:transparent;color:inherit}
    .chattext mark[risu-mark="quote2"]{color:var(--dlg)}
    .chattext mark[risu-mark="quote1"]{color:var(--dlg);opacity:.85}
    .osb-ph{display:inline-flex;align-items:center;gap:6px;margin:2px 0;padding:6px 10px;border:1px dashed rgba(127,127,127,.55);border-radius:8px;font-size:12px;line-height:1.2;opacity:.75;vertical-align:middle}
    .osb-ph svg{flex-shrink:0}
    .osb-loading{font-size:13px;opacity:.6}
  `;

  // 상세 보기의 화면 모드: 캐시에 다 있으면 바로(동기) 그리고, 없으면 읽어 온 뒤 그린다
  function mountHtmlView() {
    const host = document.getElementById('osb-html-host');
    if (!host || host.shadowRoot) return;
    const id = state.detailId;
    const c = state.index.clips[id];
    if (!c) return;
    const imgKeys = c.imgKeys || [];
    const shadow = host.attachShadow({ mode: 'open' });
    const paint = (html, css) => {
      const doc = new DOMParser().parseFromString('<div class="chattext prose"></div>', 'text/html');
      const wrap = doc.body.firstElementChild;
      wrap.innerHTML = html || '';
      sanitizeTree(wrap); // 저장된 값도 다시 정리 (가져오기 파일 등)
      for (const el of wrap.querySelectorAll(`img[src^="${IMG_REF}"], image[href^="${IMG_REF}"]`)) {
        const attr = el.localName === 'img' ? 'src' : 'href';
        const url = imgCache.get(el.getAttribute(attr).slice(IMG_REF.length));
        if (url) el.setAttribute(attr, url); else el.replaceWith(placeholderEl(doc, 'image'));
      }
      const style = document.createElement('style');
      style.textContent = HTML_BASE_CSS + '\n' + cleanCss(css || '');
      shadow.replaceChildren(style, document.importNode(wrap, true));
    };
    if (htmlCache.has(id) && (!c.cssKey || cssCache.has(c.cssKey)) && imgKeys.every((k) => imgCache.has(k))) {
      paint(htmlCache.get(id), cssCache.get(c.cssKey));
      return;
    }
    shadow.innerHTML = `<style>${HTML_BASE_CSS}</style><div class="osb-loading">화면을 불러오는 중…</div>`;
    Promise.all([loadHtml(id), loadCss(c.cssKey), ...imgKeys.map(loadImg)]).then(([html, css]) => {
      if (state.detailId !== id || !host.isConnected) return;
      paint(html, css);
    });
  }

  async function setCaptureHtml(on) {
    if (on) {
      const ok = await api.requestPluginPermission('mainDom').catch(() => false);
      if (!ok) {
        toast('화면 접근 권한이 거절되어 원문만 저장합니다.', 'error');
        on = false;
      }
    }
    state.settings.captureHtml = on;
    saveSettings();
    render();
  }

  // 스크랩의 화면 데이터만 지운다 (원문·제목·태그·메모는 유지)
  async function dropHtml(id) {
    const c = state.index.clips[id];
    if (!c?.hasHtml) return;
    const ok = await askConfirm('화면 데이터 지우기', '저장된 화면 모양(HTML·이미지·CSS)을 지웁니다.\n원문과 제목·태그·메모는 그대로 남습니다.', '지우기', true);
    if (!ok) return;
    const cssKeys = [c.cssKey];
    const imgKeys = c.imgKeys || [];
    delete c.hasHtml;
    delete c.cssKey;
    delete c.imgKeys;
    removeHtml(id);
    htmlCache.delete(id);
    gcAssets(cssKeys, imgKeys);
    saveIndex();
    toast('화면 데이터를 지웠습니다.', 'success');
    render();
  }

  // ───────────────────────── 스크랩 편집 ─────────────────────────
  function deleteClips(ids) {
    const cssKeys = [];
    const imgKeys = [];
    for (const id of ids) {
      const c = state.index.clips[id];
      if (c?.hasHtml) {
        removeHtml(id);
        htmlCache.delete(id);
        cssKeys.push(c.cssKey);
        imgKeys.push(...(c.imgKeys || []));
      }
      if (c?.hasTrans || state.translations.has(id)) {
        removeTrans(id);
        state.translations.delete(id);
      }
      delete state.index.clips[id];
      state.bodies.delete(id);
      state.selected.delete(id);
      removeBody(id);
    }
    gcAssets(cssKeys, imgKeys);
    if (state.detailId && !state.index.clips[state.detailId]) state.detailId = null;
    saveIndex();
    render();
  }

  // ───────────────────────── 내보내기·가져오기 ─────────────────────────
  async function exportAll() {
    await loadBodies();
    const data = {
      format: 'chat-bookmark',
      schema: SCHEMA,
      exportedAt: Date.now(),
      folders: state.index.folders,
      clips: [],
      css: {},
      images: {},
    };
    for (const c of Object.values(state.index.clips)) {
      const item = { ...c, text: state.bodies.get(c.id) || '' };
      const trans = c.hasTrans ? (state.translations.get(c.id) || '') : '';
      if (trans) item.translation = trans;
      if (c.hasHtml) item.html = await loadHtml(c.id);
      if (c.cssKey && !(c.cssKey in data.css)) data.css[c.cssKey] = await loadCss(c.cssKey);
      for (const k of c.imgKeys || []) if (!(k in data.images)) data.images[k] = await loadImg(k);
      data.clips.push(item);
    }
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const d = new Date();
    a.download = `chat-bookmark-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  async function importFile(file) {
    try {
      const data = JSON.parse(await file.text());
      if (data?.format !== 'chat-bookmark' || !Array.isArray(data.clips)) throw new Error('Chat Bookmark 백업 파일이 아닙니다.');
      let addedF = 0;
      let addedC = 0;
      let skipped = 0;
      for (const f of Array.isArray(data.folders) ? data.folders : []) {
        if (!f?.id || !f.name || folderById(f.id)) continue;
        state.index.folders.push({ id: String(f.id), name: String(f.name), parentId: f.parentId ? String(f.parentId) : null });
        addedF++;
      }
      // 부모가 없는 폴더는 최상위로
      for (const f of state.index.folders) if (f.parentId && !folderById(f.parentId)) f.parentId = null;
      const cssMap = data.css && typeof data.css === 'object' ? data.css : {};
      const extImages = new Map(Object.entries(data.images && typeof data.images === 'object' ? data.images : {}).filter(([, v]) => isDataImage(v)));
      const cssKeyMap = new Map(); // 파일의 키 → 정리 후 키
      const memo = new Map();
      for (const c of data.clips) {
        if (!c?.id || typeof c.text !== 'string') continue;
        if (state.index.clips[c.id]) { skipped++; continue; }
        const { text, html, translation, ...meta } = c;
        state.index.clips[c.id] = {
          id: String(c.id),
          title: String(meta.title || ''),
          role: meta.role === 'user' ? 'user' : 'char',
          savedAt: Number(meta.savedAt) || Date.now(),
          folderId: meta.folderId && folderById(meta.folderId) ? meta.folderId : null,
          tags: Array.isArray(meta.tags) ? meta.tags.map(String) : [],
          memo: String(meta.memo || ''),
          source: meta.source && typeof meta.source === 'object' ? meta.source : {},
        };
        state.bodies.set(c.id, text);
        saveBody(c.id, text);
        if (typeof translation === 'string' && translation.trim()) {
          state.index.clips[c.id].hasTrans = true;
          state.translations.set(c.id, translation);
          saveTrans(c.id, translation);
        }
        if (typeof html === 'string' && html.trim()) {
          // 다른 사람이 준 파일일 수 있으므로 저장 전에 다시 정리한다 (이미지도 다시 해시해서 중복 제거)
          const cleaned = await cleanCaptured(html, memo, extImages);
          let cssKey = null;
          let css = '';
          const srcKey = typeof meta.cssKey === 'string' ? meta.cssKey : '';
          if (srcKey && typeof cssMap[srcKey] === 'string') {
            if (!cssKeyMap.has(srcKey)) {
              const cleanedCss = cleanCss(cssMap[srcKey]).slice(0, MAX_CSS_CHARS);
              cssKeyMap.set(srcKey, { key: cleanedCss.trim() ? await hashText(cleanedCss) : null, css: cleanedCss });
            }
            ({ key: cssKey, css } = cssKeyMap.get(srcKey));
          }
          storeAssets(cssKey, css, cleaned.images);
          const clip = state.index.clips[c.id];
          clip.hasHtml = true;
          if (cssKey) clip.cssKey = cssKey;
          if (cleaned.images.size) clip.imgKeys = [...cleaned.images.keys()];
          htmlCache.set(c.id, cleaned.html);
          saveHtml(c.id, cleaned.html);
        }
        addedC++;
      }
      await saveIndex();
      toast(`가져오기 완료: 스크랩 ${addedC}개, 폴더 ${addedF}개 추가` + (skipped ? `, 중복 ${skipped}개 건너뜀` : ''), 'success');
      render();
    } catch (e) {
      toast(String(e?.message || e), 'error');
    }
  }

  // ───────────────────────── 렌더링: 사이드바 ─────────────────────────
  function navRow({ id, label, iconName, count, active, depth = 0, twisty = '', actions = '' }) {
    return `
      <div class="nav-row${active ? ' active' : ''}" style="--depth:${depth}">
        <span class="twisty"${twisty ? ` data-act="toggle-folder" data-id="${esc(id)}"` : ''}>${twisty}</span>
        <span class="nav-label" data-act="pick-folder" data-id="${esc(id)}">${icon(iconName, 15)}<span class="ellipsis">${esc(label)}</span></span>
        <span class="nav-count">${count || ''}</span>
        ${actions ? `<span class="nav-actions">${actions}</span>` : ''}
      </div>`;
  }

  function renderFolderTree(parentId, depth) {
    return childFolders(parentId).map((f) => {
      const kids = childFolders(f.id);
      const collapsed = state.collapsed.has(f.id);
      const btn = (act, ic, title) => `<button class="icon-btn xs" title="${title}" data-act="${act}" data-id="${esc(f.id)}">${icon(ic, 13)}</button>`;
      return navRow({
        id: f.id,
        label: f.name,
        iconName: 'folder',
        count: folderCount(f.id),
        active: state.folder === f.id,
        depth,
        twisty: kids.length ? icon(collapsed ? 'right' : 'down', 12) : '',
        actions: btn('new-folder', 'plus', '하위 폴더') + btn('rename-folder', 'edit', '이름 변경') + btn('move-folder', 'move', '이동') + btn('delete-folder', 'trash', '삭제'),
      }) + (kids.length && !collapsed ? renderFolderTree(f.id, depth + 1) : '');
    }).join('');
  }

  function renderSidebar() {
    const total = Object.keys(state.index.clips).length;
    const unfiled = Object.values(state.index.clips).filter((c) => !c.folderId || !folderById(c.folderId)).length;
    const tags = allTags();
    return `
      <aside class="sidebar${state.mobilePanel === 'side' ? ' open' : ''}">
        <div class="side-scroll">
          <nav class="nav-group">
            ${navRow({ id: ROOT_ALL, label: '전체 스크랩', iconName: 'layers', count: total, active: state.folder === ROOT_ALL })}
            ${navRow({ id: ROOT_UNFILED, label: '미분류', iconName: 'inbox', count: unfiled, active: state.folder === ROOT_UNFILED })}
          </nav>
          <div class="side-section">
            <span>폴더</span>
            <button class="icon-btn xs" title="새 폴더" data-act="new-folder" data-id="">${icon('folderPlus', 14)}</button>
          </div>
          <nav class="nav-group">
            ${renderFolderTree(null, 0) || '<p class="side-empty">폴더가 없습니다</p>'}
          </nav>
          <div class="side-section">
            <span>태그</span>
            ${state.tagFilter.size ? `<span class="seg">
              <button class="${state.tagMode === 'and' ? 'on' : ''}" data-act="tag-mode" title="선택한 태그를 모두 가진 스크랩">AND</button><button class="${state.tagMode === 'or' ? 'on' : ''}" data-act="tag-mode" title="선택한 태그 중 하나라도 가진 스크랩">OR</button>
            </span><button class="link" data-act="tag-clear">해제</button>` : ''}
          </div>
          <div class="tag-cloud">
            ${tags.length ? tags.map(([t, n]) => `
              <span class="tag-pill${state.tagFilter.has(t) ? ' on' : ''}" style="--h:${tagHue(t)}">
                <span class="tag-pill-main" data-act="tag-toggle" data-tag="${esc(t)}">${esc(t)}<span class="tag-n">${n}</span></span>
                <button class="tag-pill-edit" title="이름 변경·삭제" data-act="tag-rename" data-tag="${esc(t)}">${icon('edit', 11)}</button>
              </span>`).join('') : '<p class="side-empty">태그가 없습니다</p>'}
          </div>
        </div>
        <div class="side-foot">
          <button class="btn ghost sm" data-act="export">${icon('download', 14)}내보내기</button>
          <button class="btn ghost sm" data-act="import">${icon('upload', 14)}가져오기</button>
        </div>
      </aside>`;
  }

  // ───────────────────────── 렌더링: 스크랩북 ─────────────────────────
  function renderClipCard(c) {
    const trans = c.hasTrans ? (state.translations.get(c.id) || '') : '';
    const text = trans.trim() ? trans : (state.bodies.get(c.id) || '');
    const sel = state.selected.has(c.id);
    const s = c.source || {};
    const folder = c.folderId && folderById(c.folderId) ? folderById(c.folderId).name : '';
    return `
      <article class="card${sel ? ' selected' : ''}${state.selectMode ? ' selecting' : ''}" data-act="${state.selectMode ? 'toggle-select' : 'open-detail'}" data-id="${esc(c.id)}">
        ${state.selectMode ? `<span class="card-check">${sel ? icon('check', 13) : ''}</span>` : ''}
        <div class="card-meta">
          <span class="ellipsis">${esc(s.charName || '알 수 없음')}</span>
          ${c.role === 'user' ? `<span class="role-user">${icon('user', 11)}유저</span>` : ''}
          ${c.hasHtml ? `<span class="html-mark" title="화면 모양 저장됨">${icon('monitor', 12)}</span>` : ''}
          ${trans.trim() ? `<span class="trans-mark" title="번역본 저장됨">${icon('languages', 12)}</span>` : ''}
          <span class="sep"></span>
          <span class="nowrap">${fmtDate(s.messageTime || c.savedAt, false)}</span>
        </div>
        ${c.title ? `<h3 class="card-title">${esc(c.title)}</h3>` : ''}
        <p class="card-text${c.title ? '' : ' no-title'}">${esc(preview(text, 260))}</p>
        ${(c.tags?.length || folder || c.memo) ? `
          <div class="card-foot">
            ${folder && state.folder === ROOT_ALL ? `<span class="card-folder">${icon('folder', 12)}${esc(folder)}</span>` : ''}
            ${(c.tags || []).map((t) => tagChip(t)).join('')}
            ${c.memo ? `<span class="card-memo" title="${esc(preview(c.memo, 120))}">${icon('note', 12)}</span>` : ''}
          </div>` : ''}
      </article>`;
  }

  const currentFolderLabel = () => (state.folder === ROOT_ALL ? '전체 스크랩' : state.folder === ROOT_UNFILED ? '미분류' : folderPath(state.folder));

  function headingHtml(n) {
    const tagLine = state.tagFilter.size
      ? `<span class="filter-line">${Array.from(state.tagFilter).map((t) => tagChip(t)).join(`<span class="muted">${state.tagMode === 'and' ? '+' : '/'}</span>`)}</span>`
      : '';
    return `<h2>${esc(currentFolderLabel())}</h2><span class="count-pill">${n}</span>${tagLine}`;
  }

  function cardsHtml(list) {
    if (!state.bodiesLoaded) return '<div class="empty"><p>불러오는 중…</p></div>';
    if (list.length) return list.map(renderClipCard).join('');
    if (state.search || state.tagFilter.size) return `<div class="empty">${icon('search', 28)}<p>조건에 맞는 스크랩이 없습니다.</p></div>`;
    return `<div class="empty">${icon('bookmark', 30)}<p>아직 스크랩이 없습니다.</p><p class="muted small">오른쪽 채팅 패널에서 메시지를 골라 저장해 보세요.</p></div>`;
  }

  function renderLibrary() {
    const list = filteredClips();
    return `
      <main class="main">
        <div class="main-head">
          <div class="heading">${headingHtml(list.length)}</div>
          <div class="toolbar">
            <label class="search">${icon('search', 15)}<input id="osb-search" placeholder="본문·제목·메모·캐릭터 검색" value="${esc(state.search)}"></label>
            <select id="osb-sort" class="field compact" title="정렬">
              <option value="new"${state.sort === 'new' ? ' selected' : ''}>최근 저장순</option>
              <option value="old"${state.sort === 'old' ? ' selected' : ''}>오래된 순</option>
              <option value="char"${state.sort === 'char' ? ' selected' : ''}>캐릭터별</option>
              <option value="title"${state.sort === 'title' ? ' selected' : ''}>제목순</option>
            </select>
            <button class="btn ${state.selectMode ? 'primary' : 'ghost'} compact" data-act="toggle-select-mode" title="여러 개 선택">${icon('checkSquare', 15)}<span class="hide-xs">선택</span></button>
          </div>
        </div>
        ${state.selectMode ? `
          <div class="bulk">
            <span class="bulk-count">${state.selected.size}개 선택됨</span>
            <button class="link" data-act="select-all">전부 선택</button>
            <button class="link" data-act="select-none">해제</button>
            <span class="grow"></span>
            <button class="btn ghost sm" data-act="bulk-move" ${state.selected.size ? '' : 'disabled'}>${icon('move', 14)}이동</button>
            <button class="btn ghost sm" data-act="bulk-tag" ${state.selected.size ? '' : 'disabled'}>${icon('tag', 14)}태그</button>
            <button class="btn danger sm" data-act="bulk-delete" ${state.selected.size ? '' : 'disabled'}>${icon('trash', 14)}삭제</button>
          </div>` : ''}
        <div class="cards">${cardsHtml(list)}</div>
      </main>`;
  }

  function renderCardsOnly() {
    const cards = document.querySelector('.cards');
    const heading = document.querySelector('.heading');
    if (!cards) return render();
    const list = filteredClips();
    cards.innerHTML = cardsHtml(list);
    if (heading) heading.innerHTML = headingHtml(list.length);
  }

  // ───────────────────────── 렌더링: 채팅 패널 ─────────────────────────
  function renderChatPanel() {
    const p = state.picker;
    const cls = `chatpanel${state.chatHidden ? ' hidden' : ''}${state.mobilePanel === 'chat' ? ' open' : ''}`;
    const head = (title, sub = '') => `
      <div class="panel-head">
        <div class="panel-title">
          <span class="panel-kicker">현재 채팅</span>
          <span class="ellipsis"><b>${title}</b>${sub ? ` <span class="muted">· ${sub}</span>` : ''}</span>
        </div>
        <button class="icon-btn" title="채팅 다시 읽기" data-act="reload-chat">${icon('refresh', 16)}</button>
        <button class="icon-btn" title="패널 닫기" data-act="toggle-chat">${icon('x', 16)}</button>
      </div>`;
    if (!p || p.loading) return `<section class="${cls}">${head('불러오는 중…')}<div class="empty"><p>채팅을 읽고 있습니다.</p></div></section>`;
    if (p.error) return `<section class="${cls}">${head('채팅 없음')}<div class="empty">${icon('chat', 28)}<p>${esc(p.error)}</p></div></section>`;

    const saved = savedKeysFor(p.chatKey);
    const items = p.items.filter((it) => p.showUser || it.role === 'char').slice().reverse();
    return `
      <section class="${cls}">
        ${head(esc(p.charName), esc(p.chatName))}
        <div class="panel-opts">
          <label class="switch"><input type="checkbox" id="p-user" ${p.showUser ? 'checked' : ''}><span class="track"></span>유저 메시지도 보기</label>
        </div>
        <div class="msg-list">
          ${items.length ? items.map((it) => {
            const on = p.selected.has(it.key);
            const was = saved.has(it.key);
            const tState = getPickerTransState(p, it.key);
            const tBtn = describePickerTransBtn(tState);
            const shownText = tState.showingTranslated && typeof tState.text === 'string' ? tState.text : it.text;
            const pickerPreview = preview(stripThoughtsForPickerDisplay(shownText, it.text, tState.showingTranslated), 360);
            return `
              <div class="msg${on ? ' selected' : ''}${tState.showingTranslated ? ' translated' : ''}" data-act="p-toggle" data-key="${esc(it.key)}">
                <div class="msg-head">
                  <span class="checkbox${on ? ' on' : ''}">${on ? icon('check', 12) : ''}</span>
                  <span class="msg-who ${it.role}">${it.role === 'user' ? '유저' : 'AI'}</span>
                  <span class="muted small">${esc(it.label)}${it.time ? ' · ' + fmtDate(it.time) : ''}</span>
                  <span class="grow"></span>
                  <button class="picker-trans-btn${tState.showingTranslated ? ' active' : ''}" type="button" data-act="p-trans" data-key="${esc(it.key)}" aria-pressed="${tState.showingTranslated}" title="${esc(tBtn.title)}"${tBtn.disabled ? ' disabled' : ''}>${esc(tBtn.label)}</button>
                  ${was ? `<span class="saved-mark" title="이미 스크랩함">${icon('bookmark', 13)}</span>` : ''}
                </div>
                <div class="msg-body">${pickerPreview ? esc(pickerPreview) : '<span class="muted">(내용 없음)</span>'}</div>
              </div>`;
          }).join('') : '<div class="empty"><p>표시할 메시지가 없습니다.</p></div>'}
        </div>
        <div class="picker-foot">
          <div class="pf-row">
            <label class="switch" title="리수 화면에 보이는 모습(정규식·CSS 적용 결과)을 함께 저장합니다. 화면에 그려진 메시지만 가능합니다."><input type="checkbox" id="p-html" ${state.settings.captureHtml ? 'checked' : ''}><span class="track"></span>화면 모양도 함께 저장</label>
          </div>
          <div class="pf-row">
            <label class="pf-field">${icon('folder', 14)}<select id="p-folder" title="저장할 폴더">${folderOptions(p.folderId)}</select></label>
            <label class="pf-field grow">${icon('tag', 14)}<input id="p-tags" placeholder="태그 (쉼표로 구분)" value="${esc(p.tags)}" list="osb-tag-list"></label>
          </div>
          <div class="pf-row">
            <span class="small muted">${p.selected.size ? `${p.selected.size}개 선택됨` : '저장할 메시지를 고르세요'}</span>
            ${p.selected.size ? '<button class="link" data-act="p-clear">해제</button>' : ''}
            <span class="grow"></span>
            <button class="btn primary" data-act="p-save" ${p.selected.size && !p.saving ? '' : 'disabled'}>${icon('bookmark', 15)}${p.saving ? '저장 중…' : '스크랩'}</button>
          </div>
        </div>
      </section>`;
  }

  // ───────────────────────── 렌더링: 상세 보기 ─────────────────────────
  function resolveDetailView(c) {
    if (!c) return 'text';
    const hasTrans = Boolean(c.hasTrans && (state.translations.get(c.id) || '').trim());
    if (state.detailView === 'html') return c.hasHtml ? 'html' : hasTrans ? 'trans' : 'text';
    if (state.detailView === 'trans') return hasTrans ? 'trans' : c.hasHtml ? 'html' : 'text';
    if (state.detailView === 'text') return 'text';
    return c.hasHtml ? 'html' : hasTrans ? 'trans' : 'text';
  }

  function renderDetail() {
    const c = state.index.clips[state.detailId];
    if (!c) return '';
    const text = state.bodies.get(c.id) || '';
    const trans = c.hasTrans ? (state.translations.get(c.id) || '') : '';
    const hasTrans = Boolean(trans.trim());
    const s = c.source || {};
    const list = filteredClips();
    const pos = list.findIndex((x) => x.id === c.id);
    const enter = state.detailEnter;
    state.detailEnter = false;
    const view = resolveDetailView(c);
    const showHtml = !state.detailEdit && view === 'html';
    const showTrans = !state.detailEdit && view === 'trans';
    const editingText = state.detailEdit === 'text';
    const editingTrans = state.detailEdit === 'trans';
    const copyTitle = editingTrans || showTrans ? '번역 복사' : '본문 복사';
    const metaBits = [
      s.charName ? `<b>${esc(s.charName)}</b>` : '',
      s.chatName ? esc(s.chatName) : '',
      Number.isInteger(s.messageIndex) && s.messageIndex >= 0 ? `메시지 #${s.messageIndex + 1}` : s.messageIndex === -1 ? '첫 메시지' : '',
      s.messageTime ? fmtDate(s.messageTime) : '',
      c.role === 'user' ? '유저 메시지' : '',
    ].filter(Boolean);
    return `
      <div class="detail-wrap${enter ? ' enter' : ''}" data-act="close-detail-bg">
        <div class="detail" role="dialog" aria-modal="true">
          <header class="detail-bar">
            <button class="icon-btn" data-act="detail-prev" title="이전 (←)" ${pos > 0 ? '' : 'disabled'}>${icon('left', 18)}</button>
            <span class="pos">${pos >= 0 ? `${pos + 1} / ${list.length}` : ''}</span>
            <button class="icon-btn" data-act="detail-next" title="다음 (→)" ${pos >= 0 && pos < list.length - 1 ? '' : 'disabled'}>${icon('right', 18)}</button>
            <span class="grow"></span>
            ${(c.hasHtml || hasTrans) && !state.detailEdit ? `<span class="seg view-seg">
              ${c.hasHtml ? `<button class="${showHtml ? 'on' : ''}" data-act="view-html" title="리수 화면에 보이던 모습">화면</button>` : ''}${hasTrans ? `<button class="${showTrans ? 'on' : ''}" data-act="view-trans" title="저장된 번역본">번역</button>` : ''}<button class="${!showHtml && !showTrans ? 'on' : ''}" data-act="view-text" title="저장된 원문">원문</button>
            </span><span class="bar-sep"></span>` : ''}
            <button class="icon-btn" data-act="detail-copy" title="${copyTitle}">${icon('copy', 17)}</button>
            <button class="icon-btn${editingText ? ' active' : ''}" data-act="detail-edit" title="${editingText ? '원문 수정 완료' : '원문 수정'}">${icon(editingText ? 'check' : 'edit', 17)}</button>
            <button class="btn sm ${editingTrans ? 'soft active' : 'ghost'} trans-edit-btn" data-act="detail-edit-trans" title="${editingTrans ? '번역 수정 완료' : hasTrans ? '번역본 수정' : '번역본 추가'}">${icon(editingTrans ? 'check' : 'languages', 15)}<span class="hide-xs">${editingTrans ? '번역 저장' : '번역 수정'}</span></button>
            <button class="icon-btn danger" data-act="detail-delete" title="삭제">${icon('trash', 17)}</button>
            <span class="bar-sep"></span>
            <button class="icon-btn" data-act="close-detail" title="닫기 (Esc)">${icon('x', 18)}</button>
          </header>
          <div class="detail-body">
            <article class="reader">
              <input id="d-title" class="reader-title" placeholder="제목 없음" value="${esc(c.title || '')}">
              <div class="reader-meta">${metaBits.join('<span class="dot"></span>')}</div>
              ${editingText
                ? `<div class="edit-mode-hint">원문 수정 중</div><textarea id="d-text" class="reader-edit">${esc(text)}</textarea>`
                : editingTrans
                  ? `<div class="edit-mode-hint">번역 수정 중 · 내용을 비우고 저장하면 번역본이 삭제됩니다</div><textarea id="d-trans" class="reader-edit" placeholder="번역문을 입력하세요">${esc(trans)}</textarea>`
                  : showHtml
                    ? '<div class="html-view" id="osb-html-host"></div>'
                    : showTrans
                      ? `<div class="reader-text">${renderText(trans)}</div>`
                      : `<div class="reader-text">${renderText(text)}</div>`}
            </article>
            ${state.sheetOpen ? '<div class="sheet-scrim" data-act="toggle-sheet"></div>' : ''}
            <aside class="props${state.sheetOpen ? ' open' : ''}">
              <div class="sheet-handle" data-act="toggle-sheet">
                <span class="grabber"></span>
                <span class="sheet-summary">
                  <span class="sheet-item">${icon('folder', 14)}<span class="ellipsis">${esc(c.folderId && folderById(c.folderId) ? folderById(c.folderId).name : '미분류')}</span></span>
                  <span class="sheet-item">${icon('tag', 14)}${(c.tags || []).length}</span>
                  ${c.memo ? `<span class="sheet-item">${icon('note', 14)}메모</span>` : ''}
                </span>
                <span class="sheet-chev">${icon(state.sheetOpen ? 'down' : 'up', 18)}</span>
              </div>
              <div class="sheet-content">
              <div class="prop">
                <label class="prop-label">${icon('folder', 13)}폴더</label>
                <select id="d-folder" class="field">${folderOptions(c.folderId)}</select>
              </div>
              <div class="prop">
                <label class="prop-label">${icon('tag', 13)}태그</label>
                <div class="tag-editor">
                  ${(c.tags || []).map((t) => `<span class="chip removable" style="--h:${tagHue(t)}">${esc(t)}<button class="chip-x" data-act="detail-untag" data-tag="${esc(t)}" title="태그 빼기">${icon('x', 10)}</button></span>`).join('')}
                  <input id="d-tag" placeholder="${c.tags?.length ? '추가…' : '태그 입력 후 Enter'}" list="osb-tag-list">
                </div>
              </div>
              <div class="prop grow-prop">
                <label class="prop-label">${icon('note', 13)}메모</label>
                <textarea id="d-memo" class="field memo" placeholder="이 장면에 대한 메모">${esc(c.memo || '')}</textarea>
              </div>
              ${c.hasHtml ? `<button class="btn ghost sm drop-html" data-act="detail-drop-html" title="원문은 남기고 화면 모양만 지웁니다">${icon('trash', 13)}화면 데이터 지우기</button>` : ''}
              <div class="prop-foot muted small">저장 ${fmtDate(c.savedAt)} · 자동 저장됨</div>
              </div>
            </aside>
          </div>
        </div>
      </div>`;
  }

  // ───────────────────────── 렌더링: 전체 ─────────────────────────
  // 편집기 높이를 내용에 맞춰 늘려 읽기 화면과 같은 크기로 보이게 한다
  function fitEditor() {
    const ta = document.getElementById('d-text') || document.getElementById('d-trans');
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = ta.scrollHeight + 2 + 'px';
  }

  const SCROLLERS = ['.cards', '.msg-list', '.side-scroll', '.reader', '.sheet-content'];

  function render() {
    const app = document.getElementById('osb-app');
    if (!app) return;
    const focusId = document.activeElement?.id;
    const caret = document.activeElement?.selectionStart;
    const scrolls = SCROLLERS.map((s) => app.querySelector(s)?.scrollTop || 0);

    const chatCount = state.picker?.selected?.size || 0;
    const chatOn = isMobile() ? state.mobilePanel === 'chat' : !state.chatHidden;
    app.innerHTML = `
      <header class="top">
        <button class="icon-btn only-mobile" data-act="toggle-side" title="폴더·태그">${icon('menu', 18)}</button>
        <div class="brand"><span class="brand-mark">${icon('bookmark', 15)}</span><span class="brand-name">Chat Bookmark</span></div>
        <span class="grow"></span>
        <button class="icon-btn" data-act="cycle-theme" title="테마: ${THEME_LABEL[state.settings.theme]}">${themeIcon()}</button>
        <button class="btn ${chatOn ? 'soft' : 'ghost'} compact" data-act="toggle-chat" title="현재 채팅 패널">${icon('chat', 15)}<span class="hide-xs">채팅</span>${chatCount ? `<span class="badge-n">${chatCount}</span>` : ''}</button>
        <button class="icon-btn" data-act="close" title="닫기">${icon('x', 18)}</button>
      </header>
      <datalist id="osb-tag-list">${allTags().map(([t]) => `<option value="${esc(t)}">`).join('')}</datalist>
      <div class="layout">
        ${renderSidebar()}
        ${renderLibrary()}
        ${renderChatPanel()}
        ${state.mobilePanel !== 'none' ? '<div class="scrim" data-act="close-panels"></div>' : ''}
      </div>
      ${state.detailId ? renderDetail() : ''}`;

    fitEditor();
    mountHtmlView();
    SCROLLERS.forEach((s, i) => { const el = app.querySelector(s); if (el) el.scrollTop = scrolls[i]; });
    if (focusId && !modalOpen()) {
      const el = document.getElementById(focusId);
      if (el) {
        el.focus({ preventScroll: true });
        if (typeof caret === 'number' && el.setSelectionRange) try { el.setSelectionRange(caret, caret); } catch { /* select 등 */ }
      }
    }
  }

  // ───────────────────────── 상세 편집 보조 (자동 저장) ─────────────────────────
  let detailTimer = null;

  // 제목·메모·폴더·입력 중인 태그·본문을 읽어 반영
  function collectDetail() {
    clearTimeout(detailTimer);
    const c = state.index.clips[state.detailId];
    if (!c) return null;
    const title = document.getElementById('d-title');
    const memo = document.getElementById('d-memo');
    const folder = document.getElementById('d-folder');
    if (title) c.title = title.value.trim();
    if (memo) c.memo = memo.value;
    if (folder) c.folderId = folder.value || null;
    const pending = document.getElementById('d-tag')?.value;
    if (pending) c.tags = Array.from(new Set([...(c.tags || []), ...parseTags(pending)]));
    const ta = document.getElementById('d-text');
    if (ta && ta.value !== state.bodies.get(c.id)) {
      state.bodies.set(c.id, ta.value);
      saveBody(c.id, ta.value);
    }
    const taTrans = document.getElementById('d-trans');
    if (taTrans) {
      const prevTrans = state.translations.get(c.id) || '';
      if (taTrans.value !== prevTrans) {
        if (taTrans.value.trim()) {
          c.hasTrans = true;
          state.translations.set(c.id, taTrans.value);
          saveTrans(c.id, taTrans.value);
        } else {
          delete c.hasTrans;
          state.translations.delete(c.id);
          removeTrans(c.id);
        }
      }
    }
    return c;
  }

  function scheduleDetailSave() {
    clearTimeout(detailTimer);
    detailTimer = setTimeout(() => {
      const c = state.index.clips[state.detailId];
      if (!c) return;
      c.title = document.getElementById('d-title')?.value.trim() ?? c.title;
      c.memo = document.getElementById('d-memo')?.value ?? c.memo;
      saveIndex();
    }, 500);
  }

  function closeDetail() {
    if (collectDetail()) saveIndex();
    state.detailId = null;
    state.detailEdit = null;
    render();
  }

  function stepDetail(delta) {
    const list = filteredClips();
    const pos = list.findIndex((x) => x.id === state.detailId);
    const next = list[pos + delta];
    if (!next) return;
    if (collectDetail()) saveIndex();
    state.detailId = next.id;
    state.detailEdit = null;
    render();
    const reader = document.querySelector('.reader');
    if (reader) reader.scrollTop = 0;
  }

  function addTagsToDetail(raw) {
    const c = state.index.clips[state.detailId];
    if (!c || !parseTags(raw).length) return;
    collectDetail(); // 입력 중이던 제목·메모와 입력한 태그를 함께 반영
    saveIndex();
    const tagInput = document.getElementById('d-tag');
    if (tagInput) tagInput.value = '';
    render();
    document.getElementById('d-tag')?.focus();
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
  }

  // ───────────────────────── 이벤트 ─────────────────────────
  document.addEventListener('click', async (ev) => {
    const el = ev.target.closest('[data-act]');
    if (!el) {
      // 모달 바깥 배경을 누르면 취소
      if (ev.target.id === 'osb-modal') finishModal(false);
      return;
    }
    if (el.disabled) return;
    const act = el.dataset.act;
    const id = el.dataset.id;

    switch (act) {
      // 모달
      case 'modal-cancel': return finishModal(false);
      case 'modal-ok': return finishModal(true);

      // 상단·패널
      case 'close':
        finishModal(false);
        if (state.detailId && collectDetail()) saveIndex();
        state.detailId = null;
        state.detailEdit = null;
        state.mobilePanel = 'none';
        await api.hideContainer();
        return;
      case 'cycle-theme': return cycleTheme();
      case 'toggle-chat':
        if (isMobile()) state.mobilePanel = state.mobilePanel === 'chat' ? 'none' : 'chat';
        else state.chatHidden = !state.chatHidden;
        return render();
      case 'toggle-side':
        state.mobilePanel = state.mobilePanel === 'side' ? 'none' : 'side';
        return render();
      case 'close-panels':
        state.mobilePanel = 'none';
        return render();
      case 'reload-chat': return reloadChat();

      // 사이드바
      case 'pick-folder':
        state.folder = id;
        if (state.picker?.items && realFolder(id)) state.picker.folderId = id; // 보고 있는 폴더로 저장 위치를 맞춤
        if (state.mobilePanel === 'side') state.mobilePanel = 'none';
        return render();
      case 'toggle-folder':
        if (state.collapsed.has(id)) state.collapsed.delete(id); else state.collapsed.add(id);
        return render();
      case 'new-folder': return createFolder(id || null);
      case 'rename-folder': return renameFolder(id);
      case 'move-folder': return moveFolder(id);
      case 'delete-folder': return deleteFolder(id);
      case 'tag-toggle': {
        const t = el.dataset.tag;
        if (state.tagFilter.has(t)) state.tagFilter.delete(t); else state.tagFilter.add(t);
        return render();
      }
      case 'tag-mode':
        state.tagMode = state.tagMode === 'and' ? 'or' : 'and';
        return render();
      case 'tag-clear':
        state.tagFilter.clear();
        return render();
      case 'tag-rename': return renameTag(el.dataset.tag);
      case 'export': return exportAll();
      case 'import': return document.getElementById('osb-file').click();

      // 목록
      case 'toggle-select-mode':
        state.selectMode = !state.selectMode;
        state.selected.clear();
        return render();
      case 'toggle-select':
        if (state.selected.has(id)) state.selected.delete(id); else state.selected.add(id);
        return render();
      case 'select-all':
        filteredClips().forEach((c) => state.selected.add(c.id));
        return render();
      case 'select-none':
        state.selected.clear();
        return render();
      case 'bulk-move': {
        const ids = Array.from(state.selected);
        const val = await askSelect('폴더 이동', `스크랩 ${ids.length}개를 옮길 폴더를 고르세요.`, folderOptions(''));
        if (val === null) return;
        ids.forEach((cid) => { if (state.index.clips[cid]) state.index.clips[cid].folderId = val || null; });
        saveIndex();
        return render();
      }
      case 'bulk-tag': {
        const raw = await askInput('태그 추가', `스크랩 ${state.selected.size}개에 붙일 태그 (쉼표로 구분)`, '', { placeholder: '예: 명장면, 일상', list: true });
        const add = parseTags(raw || '');
        if (!add.length) return;
        state.selected.forEach((cid) => {
          const c = state.index.clips[cid];
          if (c) c.tags = Array.from(new Set([...(c.tags || []), ...add]));
        });
        saveIndex();
        return render();
      }
      case 'bulk-delete': {
        const ok = await askConfirm('스크랩 삭제', `선택한 스크랩 ${state.selected.size}개를 삭제합니다.\n되돌릴 수 없습니다.`, '삭제', true);
        if (!ok) return;
        return deleteClips(Array.from(state.selected));
      }

      // 상세
      case 'open-detail':
        state.detailId = id;
        state.detailEnter = true;
        state.sheetOpen = false;
        state.detailEdit = null;
        state.detailView = 'auto';
        return render();
      case 'close-detail-bg':
        if (ev.target !== el) return;
        return closeDetail();
      case 'close-detail': return closeDetail();
      case 'toggle-sheet':
        state.sheetOpen = !state.sheetOpen;
        return render();
      case 'view-html':
      case 'view-trans':
      case 'view-text':
        state.detailView = act.slice(5);
        return render();
      case 'detail-drop-html': return dropHtml(state.detailId);
      case 'detail-prev': return stepDetail(-1);
      case 'detail-next': return stepDetail(1);
      case 'detail-untag': {
        const c = state.index.clips[state.detailId];
        if (!c) return;
        collectDetail();
        c.tags = (c.tags || []).filter((t) => t !== el.dataset.tag);
        saveIndex();
        return render();
      }
      case 'detail-edit': {
        const wasText = state.detailEdit === 'text';
        collectDetail();
        saveIndex();
        if (wasText) {
          state.detailEdit = null;
          state.detailView = 'text';
          toast('본문을 저장했습니다.', 'success');
        } else {
          state.detailEdit = 'text';
        }
        render();
        if (state.detailEdit === 'text') document.getElementById('d-text')?.focus({ preventScroll: true });
        return;
      }
      case 'detail-edit-trans': {
        const wasTrans = state.detailEdit === 'trans';
        collectDetail();
        saveIndex();
        const c = state.index.clips[state.detailId];
        if (wasTrans) {
          state.detailEdit = null;
          state.detailView = c?.hasTrans ? 'trans' : 'auto';
          toast(c?.hasTrans ? '번역을 저장했습니다.' : '번역을 비웠습니다.', 'success');
        } else {
          state.detailEdit = 'trans';
        }
        render();
        if (state.detailEdit === 'trans') document.getElementById('d-trans')?.focus({ preventScroll: true });
        return;
      }
      case 'detail-copy': {
        const c = state.index.clips[state.detailId];
        const taTrans = document.getElementById('d-trans');
        const taText = document.getElementById('d-text');
        if (taTrans) {
          await copyText(taTrans.value);
          return toast('번역을 복사했습니다.', 'success');
        }
        if (taText) {
          await copyText(taText.value);
          return toast('본문을 복사했습니다.', 'success');
        }
        if (resolveDetailView(c) === 'trans') {
          await copyText(state.translations.get(state.detailId) || '');
          return toast('번역을 복사했습니다.', 'success');
        }
        await copyText(state.bodies.get(state.detailId) || '');
        return toast('본문을 복사했습니다.', 'success');
      }
      case 'detail-delete': {
        const ok = await askConfirm('스크랩 삭제', '이 스크랩을 삭제합니다.\n되돌릴 수 없습니다.', '삭제', true);
        if (!ok) return;
        return deleteClips([state.detailId]);
      }

      // 채팅 패널
      case 'p-trans':
        return togglePickerItemTranslation(el.dataset.key);
      case 'p-toggle': {
        const p = state.picker;
        const k = el.dataset.key;
        if (p.selected.has(k)) p.selected.delete(k); else p.selected.add(k);
        return render();
      }
      case 'p-clear':
        state.picker.selected.clear();
        return render();
      case 'p-save': return saveFromPicker();
    }
  });

  document.addEventListener('input', (ev) => {
    const t = ev.target;
    if (t.id === 'osb-search') {
      // 입력창은 그대로 두고 목록만 갱신 (한글 조합 중 입력이 끊기지 않게)
      state.search = t.value;
      renderCardsOnly();
    } else if (t.id === 'p-tags' && state.picker) {
      state.picker.tags = t.value;
    } else if (t.id === 'd-text' || t.id === 'd-trans') {
      const reader = document.querySelector('.reader');
      const top = reader?.scrollTop;
      fitEditor();
      if (reader) reader.scrollTop = top;
    } else if (t.id === 'd-title' || t.id === 'd-memo') {
      scheduleDetailSave();
    }
  });

  document.addEventListener('change', (ev) => {
    const t = ev.target;
    if (t.id === 'osb-sort') { state.sort = t.value; render(); }
    else if (t.id === 'p-user' && state.picker) { state.picker.showUser = t.checked; render(); }
    else if (t.id === 'p-folder' && state.picker) { state.picker.folderId = t.value; }
    else if (t.id === 'p-html') { setCaptureHtml(t.checked); }
    else if (t.id === 'd-folder') {
      const c = state.index.clips[state.detailId];
      if (c) { c.folderId = t.value || null; saveIndex(); }
    }
    else if (t.id === 'osb-file' && t.files?.[0]) { importFile(t.files[0]); t.value = ''; }
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.isComposing) return;
    if (modalOpen()) {
      if (ev.key === 'Escape') { ev.preventDefault(); finishModal(false); }
      else if (ev.key === 'Enter' && ev.target.tagName !== 'BUTTON') { ev.preventDefault(); finishModal(true); }
      return;
    }
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName);
    if (ev.target.id === 'd-tag' && ev.key === 'Enter') {
      ev.preventDefault();
      addTagsToDetail(ev.target.value);
    } else if (ev.target.id === 'd-tag' && ev.key === 'Backspace' && !ev.target.value) {
      // 빈 입력창에서 Backspace → 마지막 태그 빼기
      const c = state.index.clips[state.detailId];
      if (c?.tags?.length) { c.tags = c.tags.slice(0, -1); saveIndex(); render(); }
    } else if (state.detailId && !typing && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
      stepDetail(ev.key === 'ArrowLeft' ? -1 : 1);
    } else if (ev.key === 'Escape') {
      if (state.detailId && state.sheetOpen) { state.sheetOpen = false; render(); }
      else if (state.detailId) closeDetail();
      else if (state.mobilePanel !== 'none') { state.mobilePanel = 'none'; render(); }
    }
  });

  // ───────────────────────── 스타일·뼈대 ─────────────────────────
  const CSS = `
    :root{
      --radius:10px;--radius-sm:7px;
      --font:-apple-system,BlinkMacSystemFont,"Pretendard","Apple SD Gothic Neo","Segoe UI","Malgun Gothic","Noto Sans KR",sans-serif;
    }
    :root[data-theme="dark"]{
      color-scheme:dark;
      --bg:#111216;--panel:#15161b;--surface:#1b1c22;--surface-2:#22232a;--hover:#272830;
      --border:#26272f;--border-strong:#34353f;
      --text:#e8e8ed;--text-2:#b9bac4;--muted:#7f818e;
      --accent:#8d98ff;--accent-strong:#7482ff;--accent-weak:rgba(141,152,255,.13);--on-accent:#fff;
      --danger:#ff8091;--danger-weak:rgba(255,128,145,.12);--danger-fill:#d24a60;
      --dlg:#cdbcff;--code-bg:#24252d;
      --chip-s:38%;--chip-l:24%;--chip-tl:80%;
      --shadow:0 18px 50px rgba(0,0,0,.5);--shadow-sm:0 1px 2px rgba(0,0,0,.3);
      --scrim:rgba(5,5,10,.6);
    }
    :root[data-theme="light"]{
      color-scheme:light;
      --bg:#f5f5f7;--panel:#fbfbfc;--surface:#ffffff;--surface-2:#f2f2f5;--hover:#ececf1;
      --border:#e5e5eb;--border-strong:#d5d5de;
      --text:#1b1c21;--text-2:#4a4b55;--muted:#838591;
      --accent:#5463ee;--accent-strong:#4352e4;--accent-weak:rgba(84,99,238,.1);--on-accent:#fff;
      --danger:#d23c57;--danger-weak:rgba(210,60,87,.08);--danger-fill:#d23c57;
      --dlg:#6343c4;--code-bg:#f0f0f4;
      --chip-s:75%;--chip-l:94%;--chip-tl:33%;
      --shadow:0 18px 50px rgba(25,25,45,.16);--shadow-sm:0 1px 2px rgba(25,25,45,.06);
      --scrim:rgba(20,20,35,.32);
    }
    *{box-sizing:border-box}
    html,body{margin:0;height:100%;overflow:hidden;background:var(--bg);color:var(--text);font:14px/1.5 var(--font);-webkit-font-smoothing:antialiased}
    button,input,select,textarea{font:inherit;color:inherit}
    button{cursor:pointer}
    ::placeholder{color:var(--muted);opacity:1}
    ::-webkit-scrollbar{width:10px;height:10px}
    ::-webkit-scrollbar-thumb{background:var(--border-strong);border-radius:10px;border:3px solid transparent;background-clip:content-box}
    ::-webkit-scrollbar-track{background:transparent}
    .ic{flex-shrink:0;display:block}
    .grow{flex:1}.muted{color:var(--muted)}.small{font-size:12px}.nowrap{white-space:nowrap}
    .ellipsis{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}

    /* 버튼·입력 */
    .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:34px;padding:0 13px;border-radius:var(--radius-sm);border:1px solid var(--border-strong);background:var(--surface);color:var(--text);font-weight:500;white-space:nowrap;transition:background .12s,border-color .12s}
    .btn:hover:not(:disabled){background:var(--hover)}
    .btn:disabled{opacity:.45;cursor:default}
    .btn.sm{height:30px;padding:0 10px;font-size:13px}
    .btn.compact{height:34px;padding:0 10px}
    .btn.ghost{background:transparent;border-color:var(--border-strong)}
    .btn.soft{background:var(--accent-weak);border-color:transparent;color:var(--accent)}
    .btn.primary{background:var(--accent-strong);border-color:var(--accent-strong);color:var(--on-accent)}
    .btn.primary:hover:not(:disabled){background:var(--accent);border-color:var(--accent)}
    .btn.danger{color:var(--danger);border-color:var(--border-strong);background:transparent}
    .btn.danger:hover:not(:disabled){background:var(--danger-weak)}
    .btn.danger-fill{background:var(--danger-fill);border-color:var(--danger-fill);color:#fff}
    .icon-btn{display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:var(--radius-sm);border:none;background:transparent;color:var(--text-2);transition:background .12s,color .12s}
    .icon-btn:hover:not(:disabled){background:var(--hover);color:var(--text)}
    .icon-btn:disabled{opacity:.3;cursor:default}
    .icon-btn.active{background:var(--accent-weak);color:var(--accent)}
    .icon-btn.danger:hover{background:var(--danger-weak);color:var(--danger)}
    .icon-btn.xs{width:24px;height:24px;border-radius:6px}
    .link{border:none;background:none;padding:0 2px;color:var(--accent);font-size:12px}
    .link:hover{text-decoration:underline}
    .field{height:34px;padding:0 10px;border-radius:var(--radius-sm);border:1px solid var(--border-strong);background:var(--surface);min-width:0;outline:none;transition:border-color .12s,box-shadow .12s}
    textarea.field{height:auto;padding:8px 10px}
    .field:focus,.search:focus-within,.pf-field:focus-within,.tag-editor:focus-within{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-weak)}
    .field.compact{padding:0 8px}
    .badge-n{min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--accent-strong);color:#fff;font-size:11px;display:inline-flex;align-items:center;justify-content:center}

    /* 칩 */
    .chip{display:inline-flex;align-items:center;gap:3px;height:22px;padding:0 9px;border-radius:11px;font-size:12px;font-weight:500;background:hsl(var(--h) var(--chip-s) var(--chip-l));color:hsl(var(--h) 55% var(--chip-tl));white-space:nowrap}
    .chip.removable{padding-right:3px}
    .chip-x{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border:none;border-radius:50%;background:transparent;color:inherit;opacity:.65;padding:0}
    .chip-x:hover{opacity:1;background:rgba(127,127,127,.2)}

    /* 뼈대 */
    #osb-app{display:flex;flex-direction:column;height:100dvh}
    .top{display:flex;align-items:center;gap:6px;height:52px;padding:0 10px 0 14px;border-bottom:1px solid var(--border);background:var(--panel);flex-shrink:0}
    .brand{display:flex;align-items:center;gap:9px;font-weight:700;font-size:15px;letter-spacing:-.01em}
    .brand-mark{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:8px;background:var(--accent-strong);color:#fff}
    .layout{display:flex;flex:1;min-height:0;position:relative;overflow:hidden}

    /* 사이드바 */
    .sidebar{width:236px;flex-shrink:0;border-right:1px solid var(--border);background:var(--panel);display:flex;flex-direction:column;min-height:0}
    .side-scroll{flex:1;overflow-y:auto;padding:10px 8px}
    .side-section{display:flex;align-items:center;gap:6px;height:30px;padding:0 6px 0 10px;margin-top:14px;font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--muted)}
    .side-section>span:first-child{flex:1}
    .side-empty{margin:4px 10px;font-size:12px;color:var(--muted)}
    .nav-group{display:flex;flex-direction:column;gap:1px}
    .nav-row{position:relative;display:flex;align-items:center;height:32px;padding-left:calc(2px + var(--depth) * 14px);padding-right:6px;border-radius:var(--radius-sm);color:var(--text-2)}
    .nav-row:hover{background:var(--hover);color:var(--text)}
    .nav-row.active{background:var(--accent-weak);color:var(--accent);font-weight:600}
    .twisty{width:18px;height:18px;display:inline-flex;align-items:center;justify-content:center;color:var(--muted);flex-shrink:0;cursor:pointer;border-radius:4px}
    .twisty:empty{cursor:default}
    .nav-label{flex:1;display:flex;align-items:center;gap:8px;min-width:0;height:100%;cursor:pointer}
    .nav-count{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}
    .nav-row.active .nav-count{color:var(--accent)}
    .nav-actions{display:none;position:absolute;right:4px;gap:1px;background:var(--hover);border-radius:6px;padding:1px}
    .nav-row:hover .nav-actions{display:flex}
    .seg{display:inline-flex;border:1px solid var(--border-strong);border-radius:6px;overflow:hidden}
    .seg button{border:none;background:transparent;font-size:10px;font-weight:600;padding:2px 6px;color:var(--muted)}
    .seg button.on{background:var(--accent-weak);color:var(--accent)}
    .tag-cloud{display:flex;flex-wrap:wrap;gap:6px;padding:4px 8px}
    .tag-pill{display:inline-flex;align-items:center;height:26px;border-radius:13px;background:hsl(var(--h) var(--chip-s) var(--chip-l));color:hsl(var(--h) 55% var(--chip-tl));font-size:12px;font-weight:500;border:1.5px solid transparent}
    .tag-pill.on{border-color:hsl(var(--h) 60% 60%);box-shadow:0 0 0 2px hsl(var(--h) 60% 60% / .2)}
    .tag-pill-main{display:inline-flex;align-items:center;gap:5px;padding:0 4px 0 10px;cursor:pointer;height:100%}
    .tag-n{font-size:11px;opacity:.6}
    .tag-pill-edit{display:none;width:20px;height:20px;margin-right:3px;border:none;border-radius:50%;background:transparent;color:inherit;padding:0;align-items:center;justify-content:center}
    .tag-pill:hover .tag-pill-edit{display:inline-flex}
    .tag-pill:not(:hover) .tag-pill-main{padding-right:10px}
    .tag-pill-edit:hover{background:rgba(127,127,127,.2)}
    .side-foot{display:flex;gap:6px;padding:10px;border-top:1px solid var(--border)}
    .side-foot .btn{flex:1}

    /* 목록 */
    .main{flex:1;display:flex;flex-direction:column;min-width:0;background:var(--bg)}
    .main-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:16px 20px 12px}
    .heading{display:flex;align-items:center;gap:8px;min-width:0;flex:1 1 200px;flex-wrap:wrap}
    .heading h2{margin:0;font-size:19px;font-weight:700;letter-spacing:-.02em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
    .count-pill{font-size:12px;font-weight:600;color:var(--muted);background:var(--surface-2);border-radius:10px;padding:1px 8px}
    .filter-line{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap}
    .toolbar{display:flex;align-items:center;gap:6px;flex:1 1 320px;min-width:0;justify-content:flex-end}
    .search{display:flex;align-items:center;gap:7px;flex:1;min-width:0;max-width:340px;height:34px;padding:0 10px;border:1px solid var(--border-strong);border-radius:var(--radius-sm);background:var(--surface);color:var(--muted);transition:border-color .12s,box-shadow .12s}
    .search input{flex:1;border:none;outline:none;background:transparent;min-width:0;color:var(--text)}
    .bulk{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 20px 10px;padding:8px 10px 8px 14px;border-radius:var(--radius);background:var(--accent-weak)}
    .bulk-count{font-weight:600;font-size:13px;color:var(--accent)}
    .cards{flex:1;overflow-y:auto;padding:2px 20px 28px;display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:12px;align-content:start}
    .card{position:relative;display:flex;flex-direction:column;gap:7px;padding:14px 16px 13px;border-radius:var(--radius);background:var(--surface);border:1px solid var(--border);box-shadow:var(--shadow-sm);cursor:pointer;transition:border-color .12s,transform .12s,box-shadow .12s}
    .card:hover{border-color:var(--border-strong);transform:translateY(-1px);box-shadow:0 6px 18px rgba(0,0,0,.08)}
    .card.selected{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-weak)}
    .card.selecting{padding-left:44px}
    .card-check{position:absolute;left:15px;top:15px;width:18px;height:18px;border-radius:5px;border:1.5px solid var(--border-strong);display:flex;align-items:center;justify-content:center;color:#fff}
    .card.selected .card-check{background:var(--accent-strong);border-color:var(--accent-strong)}
    .card-meta{display:flex;align-items:center;gap:7px;font-size:12px;color:var(--muted);min-width:0}
    .card-meta .sep{flex:1}
    .role-user{display:inline-flex;align-items:center;gap:3px;font-size:11px;padding:0 6px;border-radius:4px;background:var(--surface-2);color:var(--text-2)}
    .card-title{margin:0;font-size:15px;font-weight:650;letter-spacing:-.01em;line-height:1.35;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .card-text{margin:0;color:var(--text-2);font-size:13.5px;line-height:1.6;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
    .card-text.no-title{color:var(--text);-webkit-line-clamp:4}
    .card-foot{display:flex;align-items:center;flex-wrap:wrap;gap:5px;margin-top:2px}
    .card-folder{display:inline-flex;align-items:center;gap:4px;font-size:12px;color:var(--muted);margin-right:2px}
    .card-memo{margin-left:auto;color:var(--muted)}
    .html-mark,.trans-mark{display:inline-flex;color:var(--accent)}
    .view-seg{margin-right:2px}
    .view-seg button{font-size:12px;padding:4px 10px}
    .trans-edit-btn{height:30px;padding:0 9px;font-size:12px;gap:5px;margin:0 2px}
    .edit-mode-hint{margin:0 auto 14px;font-size:12px;font-weight:600;color:var(--accent)}
    .picker-trans-btn{height:22px;padding:0 8px;border-radius:11px;border:1px solid var(--border-strong);background:transparent;color:var(--text-2);font-size:11px;font-weight:600;white-space:nowrap;flex-shrink:0;transition:background .12s,border-color .12s,color .12s}
    .picker-trans-btn:hover:not(:disabled){background:var(--hover);border-color:var(--accent);color:var(--accent)}
    .picker-trans-btn.active{background:var(--accent-weak);border-color:var(--accent);color:var(--accent)}
    .picker-trans-btn:disabled{opacity:.45;cursor:default}
    .html-view{font-size:15.5px;line-height:1.8;color:var(--text)}
    .empty{grid-column:1/-1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:56px 20px;color:var(--muted);text-align:center}
    .empty p{margin:4px 0 0}

    /* 채팅 패널 */
    .chatpanel{width:356px;flex-shrink:0;border-left:1px solid var(--border);background:var(--panel);display:flex;flex-direction:column;min-height:0}
    .chatpanel.hidden{display:none}
    .panel-head{display:flex;align-items:center;gap:2px;padding:12px 8px 8px 16px}
    .panel-title{flex:1;display:flex;flex-direction:column;min-width:0}
    .panel-kicker{font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--muted)}
    .panel-opts{padding:0 16px 10px;border-bottom:1px solid var(--border)}
    .switch{display:inline-flex;align-items:center;gap:8px;font-size:12px;color:var(--text-2);cursor:pointer;user-select:none}
    .switch input{display:none}
    .switch .track{position:relative;width:28px;height:16px;border-radius:8px;background:var(--border-strong);transition:background .15s}
    .switch .track::after{content:"";position:absolute;left:2px;top:2px;width:12px;height:12px;border-radius:50%;background:#fff;transition:transform .15s}
    .switch input:checked+.track{background:var(--accent-strong)}
    .switch input:checked+.track::after{transform:translateX(12px)}
    .msg-list{flex:1;overflow-y:auto;padding:10px 12px;display:flex;flex-direction:column;gap:8px}
    .msg{padding:10px 12px;border-radius:var(--radius);background:var(--surface);border:1px solid var(--border);cursor:pointer;transition:border-color .12s}
    .msg:hover{border-color:var(--border-strong)}
    .msg.selected{border-color:var(--accent);background:var(--accent-weak)}
    .msg-head{display:flex;align-items:center;gap:7px}
    .checkbox{width:16px;height:16px;border-radius:4px;border:1.5px solid var(--border-strong);display:inline-flex;align-items:center;justify-content:center;color:#fff;flex-shrink:0}
    .checkbox.on{background:var(--accent-strong);border-color:var(--accent-strong)}
    .msg-who{font-size:11px;font-weight:600;color:var(--accent)}
    .msg-who.user{color:var(--muted)}
    .saved-mark{color:var(--accent)}
    .msg-body{margin-top:6px;font-size:13px;line-height:1.55;color:var(--text-2);white-space:pre-wrap;word-break:break-word;display:-webkit-box;-webkit-line-clamp:5;-webkit-box-orient:vertical;overflow:hidden}
    .picker-foot{flex-shrink:0;display:flex;flex-direction:column;gap:8px;padding:10px 12px 12px;border-top:1px solid var(--border);background:var(--panel)}
    .pf-row{display:flex;align-items:center;gap:8px}
    .pf-field{display:flex;align-items:center;gap:6px;height:34px;padding:0 8px;border:1px solid var(--border-strong);border-radius:var(--radius-sm);background:var(--surface);color:var(--muted);min-width:0;transition:border-color .12s,box-shadow .12s}
    .pf-field select,.pf-field input{border:none;outline:none;background:transparent;color:var(--text);min-width:0;height:100%}
    .pf-field:first-child{max-width:44%}
    .pf-field.grow input{flex:1}

    /* 상세 보기 */
    .detail-wrap{position:fixed;inset:0;z-index:10;display:flex;align-items:center;justify-content:center;padding:20px;background:var(--scrim)}
    .detail-wrap.enter{animation:fade .15s ease}
    .detail-wrap.enter .detail{animation:rise .18s ease}
    .detail{width:min(1060px,100%);height:min(860px,100%);display:flex;flex-direction:column;border-radius:14px;background:var(--surface);border:1px solid var(--border);box-shadow:var(--shadow);overflow:hidden}
    .detail-bar{display:flex;align-items:center;gap:2px;height:52px;padding:0 10px;border-bottom:1px solid var(--border);flex-shrink:0}
    .pos{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums;min-width:48px;text-align:center}
    .bar-sep{width:1px;height:20px;background:var(--border);margin:0 6px}
    .detail-body{flex:1;display:flex;min-height:0}
    .reader{flex:1;overflow-y:auto;padding:34px 48px 60px;min-width:0}
    .reader>*{max-width:700px;margin-left:auto;margin-right:auto}
    .reader-title{display:block;width:100%;border:none;outline:none;background:transparent;padding:0;font-size:24px;font-weight:700;letter-spacing:-.02em;line-height:1.3;color:var(--text)}
    .reader-meta{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:10px;padding-bottom:20px;margin-bottom:24px;border-bottom:1px solid var(--border);font-size:13px;color:var(--muted)}
    .reader-meta b{color:var(--text-2);font-weight:600}
    .reader-meta .dot{width:3px;height:3px;border-radius:50%;background:var(--muted);opacity:.6}
    .reader-text{font-size:15.5px;line-height:1.85;color:var(--text);word-break:break-word}
    .reader-text p{margin:0 0 1.05em}
    .reader-text i{color:var(--text-2)}
    .reader-text .dlg{color:var(--dlg)}
    .reader-text code{font-size:.9em;background:var(--code-bg);padding:1px 5px;border-radius:4px}
    .reader-text pre{background:var(--code-bg);padding:12px 14px;border-radius:8px;white-space:pre-wrap;font-size:13px;line-height:1.6}
    .reader-edit{display:block;width:calc(100% + 28px);margin:-11px -14px 0;padding:10px 13px;min-height:200px;border:1px dashed var(--accent);border-radius:8px;background:var(--accent-weak);color:var(--text);font-size:15.5px;line-height:1.85;word-break:break-word;resize:none;overflow:hidden;outline:none}
    .reader-edit:focus{border-style:solid}
    .props{width:290px;flex-shrink:0;border-left:1px solid var(--border);background:var(--panel);display:flex;flex-direction:column;min-height:0}
    .sheet-handle,.sheet-scrim{display:none}
    .sheet-content{flex:1;overflow-y:auto;padding:22px 20px;display:flex;flex-direction:column;gap:20px}
    .prop{display:flex;flex-direction:column;gap:8px}
    .prop .field{width:100%}
    .prop-label{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:600;color:var(--muted)}
    .tag-editor{display:flex;flex-wrap:wrap;align-items:center;gap:5px;min-height:38px;padding:5px 6px;border:1px solid var(--border-strong);border-radius:var(--radius-sm);background:var(--surface);transition:border-color .12s,box-shadow .12s}
    .tag-editor input{flex:1;min-width:80px;height:24px;border:none;outline:none;background:transparent;padding:0 4px}
    .memo{min-height:120px;resize:vertical;line-height:1.6}
    .grow-prop{flex:1}
    .grow-prop .memo{flex:1}
    .prop-foot{margin-top:auto;padding-top:4px}
    .drop-html{align-self:flex-start;margin-top:auto;color:var(--danger)}
    .drop-html:hover:not(:disabled){background:var(--danger-weak)}
    .drop-html+.prop-foot{margin-top:0}

    /* 모달·토스트 */
    #osb-modal{display:none;position:fixed;inset:0;z-index:20;align-items:center;justify-content:center;padding:16px;background:var(--scrim)}
    #osb-modal.show{display:flex;animation:fade .12s ease}
    .modal-box{width:min(400px,100%);padding:20px;border-radius:14px;background:var(--surface);border:1px solid var(--border);box-shadow:var(--shadow);animation:rise .15s ease}
    .modal-box h3{margin:0 0 6px;font-size:16px;font-weight:700}
    .modal-desc{margin:0 0 14px;color:var(--text-2);font-size:13px;line-height:1.6;white-space:pre-line}
    .modal-box .field{width:100%;margin-bottom:4px}
    .modal-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:16px}
    #osb-toast{position:fixed;left:50%;bottom:24px;z-index:30;display:flex;align-items:center;gap:8px;max-width:90vw;padding:10px 16px;border-radius:10px;background:var(--text);color:var(--bg);font-size:13px;font-weight:500;box-shadow:var(--shadow);opacity:0;pointer-events:none;transform:translate(-50%,12px);transition:opacity .2s,transform .2s}
    #osb-toast.show{opacity:1;transform:translate(-50%,0)}
    #osb-toast.error{background:var(--danger-fill);color:#fff}
    @keyframes fade{from{opacity:0}}
    @keyframes rise{from{opacity:0;transform:translateY(8px)}}

    .scrim{display:none}
    .only-mobile{display:none}
    @media (max-width:1100px){
      .sidebar{width:210px}
      .chatpanel{width:320px}
      .props{width:250px}
      .reader{padding:28px 32px 48px}
    }
    @media (max-width:860px){
      .detail-body{flex-direction:column;overflow-y:auto}
      .reader{overflow:visible;flex:none;padding:24px 22px 28px}
      .props{width:auto;border-left:none;border-top:1px solid var(--border)}
      .sheet-content{overflow:visible;padding:18px 22px 24px}
      .memo{min-height:90px}
    }
    @media (max-width:720px){
      .only-mobile{display:inline-flex}
      .hide-xs{display:none}
      .brand-name{font-size:14px}
      .sidebar,.chatpanel{position:absolute;top:0;bottom:0;z-index:6;transition:transform .22s ease}
      .sidebar{left:0;width:82vw;max-width:300px;transform:translateX(-105%)}
      .chatpanel,.chatpanel.hidden{display:flex;right:0;width:92vw;max-width:420px;transform:translateX(105%)}
      .sidebar.open,.chatpanel.open{transform:none;box-shadow:var(--shadow)}
      .scrim{display:block;position:absolute;inset:0;z-index:5;background:var(--scrim)}
      .nav-actions{display:flex;position:static;background:none}
      .tag-pill-edit{display:inline-flex}
      .tag-pill:not(:hover) .tag-pill-main{padding-right:4px}
      .main-head{padding:14px 14px 10px}
      .toolbar{flex-basis:100%}
      .search{max-width:none}
      .bulk{margin:0 14px 10px}
      .cards{grid-template-columns:1fr;padding:2px 14px 24px;gap:10px}
      .detail-wrap{padding:0}
      .detail{width:100%;height:100%;border-radius:0;border:none}
      .reader-title{font-size:21px}
      .reader-text,.reader-edit{font-size:15px}
      .detail-body{position:relative;overflow:hidden}
      .reader{flex:1;overflow-y:auto;padding:22px 20px 96px}
      .props{position:absolute;left:0;right:0;bottom:0;z-index:3;max-height:82%;border-top:1px solid var(--border);border-radius:16px 16px 0 0;background:var(--surface);box-shadow:0 -8px 30px rgba(0,0,0,.18);transform:translateY(calc(100% - 60px));transition:transform .25s ease}
      .props.open{transform:none}
      .sheet-handle{display:flex;position:relative;align-items:center;gap:10px;height:60px;flex-shrink:0;padding:6px 14px 0 20px;cursor:pointer;user-select:none}
      .grabber{position:absolute;top:7px;left:50%;width:36px;height:4px;margin-left:-18px;border-radius:2px;background:var(--border-strong)}
      .sheet-summary{flex:1;display:flex;align-items:center;gap:14px;min-width:0;font-size:13px;color:var(--text-2)}
      .sheet-item{display:inline-flex;align-items:center;gap:5px;min-width:0;color:var(--text-2)}
      .sheet-item .ic{color:var(--muted)}
      .sheet-chev{color:var(--muted)}
      .sheet-content{overflow-y:auto;padding:4px 20px 24px;gap:18px}
      .props:not(.open) .sheet-content{visibility:hidden}
      .sheet-scrim{display:block;position:absolute;inset:0;z-index:2;background:var(--scrim);animation:fade .15s ease}
      .grow-prop,.grow-prop .memo{flex:none}
    }
  `;

  function mountShell() {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    applyTheme();
    document.body.innerHTML = `
      <div id="osb-app"></div>
      <div id="osb-modal"></div>
      <div id="osb-toast"></div>
      <input type="file" id="osb-file" accept=".json,application/json" hidden>`;
  }

  async function openUI() {
    state.detailId = null;
    state.detailEdit = null;
    state.detailView = 'auto';
    state.mobilePanel = 'none';
    applyTheme();
    render();
    await api.showContainer('fullscreen');
    // 채팅은 열 때마다 새로 읽고, 본문은 처음 한 번만 읽는다
    await Promise.all([reloadChat(), loadBodies().then(render)]);
  }

  // ───────────────────────── 초기화 ─────────────────────────
  try {
    mountShell();
    await loadIndex();
    applyTheme();

    try {
      const part = await api.registerButton(
        { name: 'Chat Bookmark', icon: '🔖', iconType: 'html', location: 'chat', id: BUTTON_ID },
        () => openUI(),
      );
      state.parts.push(part?.id || BUTTON_ID);
    } catch (e) {
      console.error(TAG, '버튼 등록 실패', e);
    }
    const setting = await api.registerSetting('Chat Bookmark', () => openUI(), '🔖', 'html', SETTING_ID);
    state.parts.push(setting?.id || SETTING_ID);

    await api.onUnload(async () => {
      clearTimeout(toastTimer);
      clearTimeout(detailTimer);
      for (const id of state.parts) {
        try { await api.unregisterUIPart(id); } catch { /* 이미 해제됨 */ }
      }
      state.parts = [];
    });

    console.log(`${TAG} v${VERSION} loaded`);
  } catch (e) {
    console.error(TAG, '초기화 실패', e);
  }
})();

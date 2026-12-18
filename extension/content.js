// ==UserScript==
// @name         Claude Cleaner with Filters
// @namespace    claude-cleaner
// @version      2.0
// @description  Bulk-delete claude.ai chats with flexible filters. Starred chats are never touched.
// @match        https://claude.ai/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==
//
// Работает тремя способами: как расширение Chrome, как скрипт Tampermonkey и вставкой в консоль DevTools.
// Строки интерфейса лежат в i18n.js (globalThis.__ccI18n); его нужно загрузить раньше этого файла.

(() => {
  if (window.__claudeCleaner) { window.__claudeCleaner.show(); return; }

  const CONCURRENCY = 4;
  const STATS_VERSION = 3;               // поднять, если меняется состав статистики — кэш пересчитается
  const LS_FILTERS = 'claudeCleaner.filters.v2';
  const LS_PRESETS = 'claudeCleaner.presets.v2';
  const LS_COLS = 'claudeCleaner.columns.v1';
  const LS_BACKUP = 'claudeCleaner.backupBeforeDelete';
  const MAX_ROWS = 1000;
  const LS_LANG = 'claudeCleaner.lang';
  const NO_PROJECT = '__none__';         // внутренний код «без проекта»; на экране — перевод
  const DONATE = { kofi: ['Ko-fi', 'https://ko-fi.com/oscarlumiere'], boosty: ['Boosty', 'https://boosty.to/iozz'] };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ======================= язык интерфейса =======================
  const I18N = globalThis.__ccI18n || { en: {} };
  const LANG_NAMES = { en: 'English', ru: 'Русский', es: 'Español', pt_BR: 'Português (Brasil)', de: 'Deutsch', fr: 'Français', it: 'Italiano', ja: '日本語', ko: '한국어', zh_CN: '简体中文' };
  function pickLang() {
    try { const saved = localStorage.getItem(LS_LANG); if (saved && I18N[saved]) return saved; } catch {}
    for (const l of navigator.languages || [navigator.language || 'en']) {
      const n = String(l).replace('-', '_');
      if (I18N[n]) return n;
      const base = n.split('_')[0];
      if (base === 'pt' && I18N.pt_BR) return 'pt_BR';
      if (base === 'zh' && I18N.zh_CN) return 'zh_CN';
      if (I18N[base]) return base;
    }
    return 'en';
  }
  let lang = pickLang();
  const bcp = () => lang.replace('_', '-');
  const fmt = (n) => Number(n).toLocaleString(bcp());
  // t('key', {n: 5}) — подстановка {n}; если значение в словаре — объект, это формы множественного числа
  function t(key, p = {}) {
    let s = I18N[lang]?.[key] ?? I18N.en?.[key] ?? key;
    if (typeof s === 'object') s = s[new Intl.PluralRules(bcp()).select(p.n ?? 0)] ?? s.other;
    return String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? (typeof p[k] === 'number' ? fmt(p[k]) : p[k]) : m));
  }
  const chats = (n) => t('chats', { n });

  // ======================= API =======================
  async function api(path, opts = {}) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await fetch('/api' + path, { credentials: 'include', ...opts });
      if (res.status === 429 || res.status >= 500) { await sleep(1500 * (attempt + 1)); continue; }
      if (!res.ok) throw new Error(`${opts.method || 'GET'} ${path}: HTTP ${res.status}`);
      const txt = await res.text();
      return txt ? JSON.parse(txt) : null;
    }
    throw new Error(`${path}: ${t('err.rateLimit')}`);
  }

  async function getOrg() {
    const orgs = await api('/organizations');
    const org = orgs.find((o) => (o.capabilities || []).includes('chat')) || orgs[0];
    return org.uuid;
  }

  async function listAll(org, onProgress) {
    const seen = new Map();
    const LIMIT = 100;
    for (let offset = 0; ; offset += LIMIT) {
      const page = await api(`/organizations/${org}/chat_conversations?limit=${LIMIT}&offset=${offset}`);
      let added = 0;
      for (const c of page) if (!seen.has(c.uuid)) { seen.set(c.uuid, c); added++; }
      onProgress(seen.size);
      if (page.length < LIMIT || added === 0) break;
    }
    return [...seen.values()];
  }

  async function listProjects(org) {
    try { return (await api(`/organizations/${org}/projects`)) || []; } catch { return []; }
  }

  const fullUrl = (org, u) => `/organizations/${org}/chat_conversations/${u}?tree=True&rendering_mode=messages&render_all_tools=true`;

  // ======================= кэш (IndexedDB) =======================
  function idb() {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open('claudeCleaner', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('stats', { keyPath: 'uuid' });
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  async function cacheAll(db) {
    return new Promise((resolve) => {
      const out = {};
      const req = db.transaction('stats').objectStore('stats').openCursor();
      req.onsuccess = () => { const c = req.result; if (c) { out[c.key] = c.value; c.continue(); } else resolve(out); };
      req.onerror = () => resolve(out);
    });
  }
  function cachePut(db, v) { try { db.transaction('stats', 'readwrite').objectStore('stats').put(v); } catch {} }
  function cacheDel(db, k) { try { db.transaction('stats', 'readwrite').objectStore('stats').delete(k); } catch {} }

  // ======================= разбор чата =======================
  const WEB_TOOLS = /^(web_?search|web_?fetch|websearch|webfetch)$/i;
  const BROWSER_TOOLS = /chrome|browser|computer/i;
  const FILE_TOOLS = /^(artifacts?|create_file|str_replace.*|write|edit|bash|repl|present_files|sendsuserfile|senduserfile)$/i;

  function partText(p) { return p.type === 'text' ? (p.text || '') : ''; }
  function msgText(m) {
    const parts = m.content || [];
    const t = parts.map(partText).join('\n');
    return t || (typeof m.text === 'string' ? m.text : '');
  }
  // Письменность первого сообщения: по большинству букв.
  const SCRIPTS = { latin: /\p{Script=Latin}/gu, cyrillic: /\p{Script=Cyrillic}/gu, cjk: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu, arabic: /\p{Script=Arabic}/gu };
  function detectScript(s) {
    let best = 'other', max = 0;
    for (const [k, re] of Object.entries(SCRIPTS)) { const n = (s.match(re) || []).length; if (n > max) { max = n; best = k; } }
    return best;
  }

  function computeStats(conv, full) {
    const msgs = (full.chat_messages || []).slice().sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    const st = {
      uuid: conv.uuid, v: STATS_VERSION, updated_at: conv.updated_at,
      human: 0, assistant: 0, total: msgs.length, humanChars: 0, asstChars: 0,
      files: 0, images: 0, codeBlocks: 0, thinking: 0, toolCalls: 0,
      web: 0, browser: 0, fileTools: 0, mcp: 0, toolNames: [],
      branches: 0, firstAt: null, lastAt: null,
      first: '', firstLen: 0, maxAsst: 0, links: 0, lastSender: '',
      humanText: '', allText: '', fileNames: '',
    };
    let lastMsgAt = '';
    const tools = new Set(), children = {};
    let human = [], all = [], fileNames = [];
    for (const m of msgs) {
      const t = msgText(m);
      if (m.parent_message_uuid) children[m.parent_message_uuid] = (children[m.parent_message_uuid] || 0) + 1;
      if (m.created_at) {
        if (!st.firstAt || m.created_at < st.firstAt) st.firstAt = m.created_at;
        if (!st.lastAt || m.created_at > st.lastAt) st.lastAt = m.created_at;
      }
      if (!lastMsgAt || (m.created_at || '') >= lastMsgAt) { lastMsgAt = m.created_at || lastMsgAt; st.lastSender = m.sender; }
      for (const a of m.attachments || []) { st.files++; fileNames.push(a.file_name || ''); }
      for (const f of [...(m.files || []), ...(m.files_v2 || [])]) {
        st.files++; fileNames.push(f.file_name || '');
        if (f.file_kind === 'image' || /^image\//.test(f.media_type || '')) st.images++;
      }
      for (const p of m.content || []) {
        if (p.type === 'image') st.images++;
        if (p.type === 'thinking') st.thinking++;
        if (p.type === 'tool_use') {
          st.toolCalls++;
          const n = p.name || '';
          tools.add(n);
          if (WEB_TOOLS.test(n)) st.web++;
          else if (BROWSER_TOOLS.test(n)) st.browser++;
          else if (FILE_TOOLS.test(n)) st.fileTools++;
          if (n.startsWith('mcp__')) st.mcp++;
        }
      }
      if (m.sender === 'human') {
        st.human++; st.humanChars += t.length; human.push(t);
        if (!st.first) { st.first = t.slice(0, 300); st.firstLen = t.trim().length; }
        st.links += (t.match(/https?:\/\/\S+/g) || []).length;
      } else {
        st.assistant++; st.asstChars += t.length; if (t.length > st.maxAsst) st.maxAsst = t.length;
        st.codeBlocks += Math.floor((t.match(/```/g) || []).length / 2);
      }
      all.push(t);
    }
    for (const k in children) if (children[k] > 1) st.branches += children[k] - 1;
    st.toolNames = [...tools];
    st.humanText = human.join('\n').toLowerCase().slice(0, 40000);
    st.allText = all.join('\n').toLowerCase().slice(0, 80000);
    st.fileNames = fileNames.join(' ').toLowerCase();
    return st;
  }

  async function pool(items, n, fn) {
    let i = 0;
    await Promise.all(Array.from({ length: n }, async () => {
      while (i < items.length) { const k = i++; await fn(items[k], k); }
    }));
  }

  // ======================= описание фильтров =======================
  // range: min/max по числу; date: от/до; tri: с/без; words: слова; multi: выбор из списка.
  const CATS = [
    { id: 'size', items: [
      { id: 'human', type: 'range', key: 'human' },
      { id: 'assistant', type: 'range', key: 'assistant' },
      { id: 'total', type: 'range', key: 'total' },
      { id: 'humanChars', type: 'range', key: 'humanChars' },
      { id: 'asstChars', type: 'range', key: 'asstChars' },
      { id: 'chars', type: 'range', key: 'chars' },
      { id: 'firstLen', type: 'range', key: 'firstLen' },
      { id: 'avgHuman', type: 'range', key: 'avgHuman' },
      { id: 'maxAsst', type: 'range', key: 'maxAsst' },
      { id: 'branches', type: 'range', key: 'branches' },
    ] },
    { id: 'time', items: [
      { id: 'created', type: 'date', key: 'created_at' },
      { id: 'updated', type: 'date', key: 'updated_at' },
      { id: 'idle', type: 'range', key: 'idleDays' },
      { id: 'span', type: 'range', key: 'spanMin' },
    ] },
    { id: 'state', items: [
      { id: 'unanswered', type: 'tri', key: 'unanswered' },
      { id: 'dup', type: 'tri', key: 'dup' },
      { id: 'unread', type: 'tri', key: 'unread' },
      { id: 'untitled', type: 'tri', key: 'untitled' },
    ] },
    { id: 'text', items: [
      { id: 'inc', type: 'words', mode: 'include' },
      { id: 'exc', type: 'words', mode: 'exclude' },
      { id: 'links', type: 'tri', key: 'links' },
      { id: 'lang', type: 'multi', key: 'lang', options: () => ['latin', 'cyrillic', 'cjk', 'arabic', 'other'], show: (v) => t('script.' + v) },
    ] },
    { id: 'content', items: [
      { id: 'files', type: 'tri', key: 'files' },
      { id: 'images', type: 'tri', key: 'images' },
      { id: 'code', type: 'tri', key: 'codeBlocks' },
      { id: 'fileTools', type: 'tri', key: 'fileTools' },
      { id: 'tools', type: 'tri', key: 'toolCalls' },
      { id: 'web', type: 'tri', key: 'web' },
      { id: 'browser', type: 'tri', key: 'browser' },
      { id: 'mcp', type: 'tri', key: 'mcp' },
      { id: 'thinking', type: 'tri', key: 'thinking' },
      { id: 'toolName', type: 'multi', key: 'toolNames', options: () => state.allTools },
    ] },
    { id: 'where', items: [
      { id: 'project', type: 'multi', key: 'projectName', options: () => state.allProjects, show: (v) => (v === NO_PROJECT ? t('noProject') : v) },
      { id: 'model', type: 'multi', key: 'model', options: () => state.allModels },
      { id: 'sensitive', type: 'tri', key: 'sensitive' },
    ] },
  ];
  const ALL_FILTERS = CATS.flatMap((c) => c.items);
  const WHERE = ['title', 'summary', 'first', 'mine', 'all', 'files'];

  function blankFilters() {
    const f = {};
    for (const d of ALL_FILTERS) {
      if (d.type === 'range') f[d.id] = { on: false, min: '', max: '' };
      if (d.type === 'date') f[d.id] = { on: false, from: '', to: '' };
      if (d.type === 'tri') f[d.id] = { on: false, val: 'without' };
      if (d.type === 'words') f[d.id] = { on: false, words: '', where: ['title', 'first'], all: false, regex: false };
      if (d.type === 'multi') f[d.id] = { on: false, sel: [] };
    }
    return f;
  }
  function withPatch(patch) {
    const f = blankFilters();
    for (const k in patch) f[k] = { ...f[k], on: true, ...patch[k] };
    return f;
  }

  // Пресеты собраны из признаков, общих для любого пользователя, а не из конкретных слов.
  // Почти везде включена «страховка»: нет кода, нет артефактов, нет файлов, не из проекта.
  const BUILTIN_PRESETS = {
    empty: { assistant: { max: 0 } },
    starts: { human: { max: 1 }, firstLen: { max: 20 }, files: { val: 'without' }, project: { sel: [NO_PROJECT] } },
    oneShot: { human: { max: 1 }, code: { val: 'without' }, fileTools: { val: 'without' }, files: { val: 'without' }, project: { sel: [NO_PROJECT] } },
    shortRef: { human: { max: 3 }, avgHuman: { max: 200 }, code: { val: 'without' }, fileTools: { val: 'without' }, files: { val: 'without' }, project: { sel: [NO_PROJECT] } },
    quick: { span: { max: 5 }, human: { max: 4 }, code: { val: 'without' }, fileTools: { val: 'without' }, files: { val: 'without' }, project: { sel: [NO_PROJECT] } },
    abandoned: { unanswered: { val: 'with' }, human: { max: 3 }, code: { val: 'without' }, fileTools: { val: 'without' }, files: { val: 'without' }, project: { sel: [NO_PROJECT] } },
    dups: { dup: { val: 'with' }, project: { sel: [NO_PROJECT] } },
    webOnce: { web: { val: 'with' }, human: { max: 2 }, code: { val: 'without' }, fileTools: { val: 'without' }, files: { val: 'without' }, project: { sel: [NO_PROJECT] } },
    unreadOld: { unread: { val: 'with' }, idle: { min: 30 }, code: { val: 'without' }, fileTools: { val: 'without' }, files: { val: 'without' }, project: { sel: [NO_PROJECT] } },
    oldIdle: { idle: { min: 180 }, project: { sel: [NO_PROJECT] } },
    oldShort: { idle: { min: 365 }, human: { max: 5 }, project: { sel: [NO_PROJECT] } },
  };

  // ======================= состояние =======================
  const state = {
    org: null, db: null, rows: [], allModels: [], allProjects: [NO_PROJECT], allTools: [],
    f: loadJSON(LS_FILTERS) || withPatch(BUILTIN_PRESETS.oneShot),
    manualOn: new Set(), manualOff: new Set(), selected: new Set(),
    sortKey: 'human', sortDir: 1, onlyMatches: true,
  };
  function loadJSON(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }
  function saveJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
  // старые сохранённые фильтры могут не знать новых полей
  state.f = { ...blankFilters(), ...state.f };
  // до 2.7 в фильтрах хранились русские значения: «(без проекта)» и ru/en/другой
  function migrateFilters(f) {
    const map = { '(без проекта)': NO_PROJECT, ru: 'cyrillic', en: 'latin', 'другой': 'other' };
    for (const id of ['project', 'lang']) if (f?.[id]?.sel) f[id].sel = f[id].sel.map((v) => (id === 'lang' || v === '(без проекта)' ? map[v] ?? v : v));
    return f;
  }
  migrateFilters(state.f);
  if (localStorage.getItem(LS_FILTERS)) saveJSON(LS_FILTERS, state.f);
  { const own = loadJSON(LS_PRESETS); if (own) { for (const k in own) migrateFilters(own[k]); saveJSON(LS_PRESETS, own); } }
  try { localStorage.removeItem('claudeCleaner.cache.v1'); } catch {} // кэш версии 1 жил в localStorage

  // Повтор: одинаковый (после нормализации) первый вопрос. Самый свежий чат группы остаётся, старые помечаются.
  function markDuplicates(rows) {
    const norm = (t) => (t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const groups = {};
    for (const r of rows) { const k = norm(r.first); if (k.length >= 3) (groups[k] = groups[k] || []).push(r); }
    for (const g of Object.values(groups)) {
      if (g.length < 2) continue;
      g.sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
      g.forEach((r, i) => { r.dup = i ? 1 : 0; });
    }
  }

  function makeRow(conv, st, projNames) {
    const pid = conv.project_uuid || (conv.project && (conv.project.uuid || (typeof conv.project === 'string' ? conv.project : null)));
    const pname = pid ? (conv.project?.name || projNames[pid] || `project ${pid.slice(0, 6)}`) : NO_PROJECT;
    return {
      ...st,
      uuid: conv.uuid, name: conv.name || '', summary: (conv.summary || '').toLowerCase(),
      created_at: conv.created_at, updated_at: conv.updated_at, model: conv.model || '?',
      starred: !!conv.is_starred, projectName: pname,
      sensitive: conv.settings?.has_sensitive_data ? 1 : 0,
      avgHuman: st.human ? Math.round(st.humanChars / st.human) : 0,
      unanswered: st.lastSender === 'human' ? 1 : 0,
      unread: conv.last_read_at && conv.latest_assistant_output_at && conv.last_read_at < conv.latest_assistant_output_at ? 1 : 0,
      dup: 0,
      untitled: !conv.name || /^(new chat|untitled|новый чат|nuevo chat|nova conversa|neuer chat|nouvelle conversation|nuova chat|新しいチャット|새 채팅|新对话|新聊天)$/i.test(conv.name.trim()) ? 1 : 0,
      chars: st.humanChars + st.asstChars,
      spanMin: st.firstAt && st.lastAt ? Math.round((new Date(st.lastAt) - new Date(st.firstAt)) / 6e4) : 0,
      lang: detectScript(st.first || ''),
    };
  }

  // ======================= логика фильтров =======================
  function wordList(s, keepCase) { return s.split(',').map((w) => (keepCase ? w.trim() : w.trim().toLowerCase())).filter(Boolean); }
  function hayFor(r, where) {
    return where.map((w) => ({ title: r.name.toLowerCase(), summary: r.summary, first: r.first.toLowerCase(), mine: r.humanText, all: r.allText, files: r.fileNames }[w] || '')).join('\n');
  }
  // protect = true для «Не содержит»: при сомнении считаем, что слово есть, и чат не выбираем.
  // Сомнение — неверная регулярка или текст, обрезанный при сохранении (40k/80k символов).
  function wordsMatch(r, cfg, protect = false) {
    const words = wordList(cfg.words, cfg.regex);
    if (!words.length) return null;
    const hay = hayFor(r, cfg.where);
    const cut = (cfg.where.includes('mine') && r.humanText.length >= 40000) || (cfg.where.includes('all') && r.allText.length >= 80000);
    const test = (w) => {
      let hit;
      if (cfg.regex) { try { hit = new RegExp(w, 'im').test(hay); } catch { return protect; } } else hit = hay.includes(w);
      return hit || (protect && cut);
    };
    return cfg.all ? words.every(test) : words.some(test);
  }

  // Галочка без значения (пустые «от/до», нет слов, ничего не выбрано) ничего не ограничивает
  // и не должна считаться фильтром: иначе одна такая галочка выбирала бы все чаты.
  function constrains(d) {
    const c = state.f[d.id];
    if (!c || !c.on) return false;
    if (d.type === 'range') return c.min !== '' || c.max !== '';
    if (d.type === 'date') return !!(c.from || c.to);
    if (d.type === 'words') return wordList(c.words, c.regex).length > 0;
    if (d.type === 'multi') return c.sel.length > 0;
    return true;
  }
  function activeCount() { return ALL_FILTERS.filter((d) => state.f[d.id] && state.f[d.id].on).length; }
  function effectiveCount() { return ALL_FILTERS.filter(constrains).length; }

  function matches(r) {
    if (r.starred) return false;
    if (!effectiveCount()) return false;   // без фильтров не выбираем ничего: «всё» удаляется только руками
    for (const d of ALL_FILTERS) {
      const c = state.f[d.id];
      if (!c || !c.on) continue;
      if (d.type === 'range') {
        const v = r[d.key];
        if (c.min !== '' && v < +c.min) return false;
        if (c.max !== '' && v > +c.max) return false;
      } else if (d.type === 'date') {
        const v = (r[d.key] || '').slice(0, 10);
        if (c.from && v < c.from) return false;
        if (c.to && v > c.to) return false;
      } else if (d.type === 'tri') {
        const has = r[d.key] > 0;
        if (c.val === 'with' && !has) return false;
        if (c.val === 'without' && has) return false;
      } else if (d.type === 'words') {
        const m = wordsMatch(r, c, d.mode === 'exclude');
        if (m === null) continue;
        if (d.mode === 'include' && !m) return false;
        if (d.mode === 'exclude' && m) return false;
      } else if (d.type === 'multi') {
        if (!c.sel.length) continue;
        const v = r[d.key];
        const ok = Array.isArray(v) ? v.some((x) => c.sel.includes(x)) : c.sel.includes(v);
        if (!ok) return false;
      }
    }
    return true;
  }

  // ======================= интерфейс =======================
  // Внешний вид берётся из дизайн-системы claude.ai (токены --cds-*, шрифты Anthropic Sans/Serif),
  // поэтому панель выглядит частью сайта и сама следует светлой/тёмной теме. Значения после запятой —
  // запасные (тёмная тема) на случай, если сайт переименует токены.
  // Смысловые акценты — в ролях той же системы: главное действие — фирменный clay (brand),
  // «стоит обновить» — warning, необратимое — danger, фокус — accent.
  const css = `
  #cc-root{
    --bg:var(--cds-surface-1,#191919);--surface:var(--cds-surface-panel,#1f1f1f);--popover:var(--cds-surface-popover,#303030);
    --card:var(--cds-fill-card-hover,rgba(255,255,255,.05));--ghost-hover:var(--cds-fill-ghost-hover,rgba(255,255,255,.075));
    --control:var(--cds-fill-control,rgba(255,255,255,.1));--control-hover:var(--cds-fill-control-hover,rgba(255,255,255,.2));
    --line:var(--cds-alpha-2,rgba(255,255,255,.1));--line-soft:var(--cds-border,rgba(255,255,255,.04));
    --text:var(--cds-text-primary,rgba(255,255,255,.93));--muted:var(--cds-text-secondary,rgba(255,255,255,.57));--faint:var(--cds-text-placeholder,rgba(255,255,255,.45));
    --brand:var(--cds-fill-brand,#ba5b3c);--brand-hi:var(--cds-fill-brand-hover,#d97757);--on-brand:var(--cds-on-brand,#fff);
    --brand-tint:var(--cds-bg-tint-orange,rgba(210,95,37,.12));--brand-text:var(--cds-text-tint-orange,#f18a59);
    --warn:var(--cds-fill-warning,#fbb315);--on-warn:var(--cds-on-warning,#442800);--warn-tint:var(--cds-bg-tint-yellow,rgba(251,179,21,.08));--warn-text:var(--cds-text-warning,#e49c06);
    --danger:var(--cds-fill-danger,#dc3c3d);--danger-hi:var(--cds-fill-danger-hover,#c83839);--on-danger:var(--cds-on-danger,#fff);--disabled:var(--cds-fill-disabled,rgba(255,255,255,.05));
    --focus:var(--cds-fill-accent,#257de0);--backdrop:var(--cds-backdrop,rgba(0,0,0,.5));
    --r:var(--cds-radius,8px);--r-card:var(--radius-card,12px);--r-panel:var(--radius-2xl,16px);
    --sans:var(--font-anthropic-sans,system-ui,-apple-system,"Segoe UI",sans-serif);--serif:var(--font-anthropic-serif,Georgia,serif);
    --fast:var(--cds-dur-snap,.12s);--base:var(--cds-dur-base,.2s);
    position:fixed;inset:16px;z-index:99999;display:flex;flex-direction:column;overflow:hidden;
    background:var(--bg);color:var(--text);border:1px solid var(--line);border-radius:var(--r-panel);
    font:14px/1.45 var(--sans);-webkit-font-smoothing:antialiased;
    box-shadow:0 24px 64px rgba(0,0,0,.35),0 2px 8px rgba(0,0,0,.2);animation:cc-in var(--base) ease-out}
  @keyframes cc-in{from{opacity:0;transform:translateY(6px) scale(.995)}}
  @media (prefers-reduced-motion:reduce){#cc-root,#cc-root *{animation:none!important;transition:none!important}}
  #cc-root *{box-sizing:border-box;scrollbar-width:thin;scrollbar-color:var(--line) transparent}
  #cc-root :focus-visible{outline:2px solid var(--focus);outline-offset:2px;border-radius:6px}

  /* кнопки: как в Claude — спокойные контурные, одна залитая главная */
  #cc-root button,#cc-root select{font:inherit;font-size:13px;color:var(--text);background:transparent;border:1px solid var(--line);
    border-radius:var(--r);height:32px;padding:0 12px;cursor:pointer;
    transition-property:background-color,border-color,color,transform;transition-duration:var(--fast);transition-timing-function:ease-out}
  #cc-root select{background:var(--surface)}
  #cc-root button:hover:not(:disabled),#cc-root select:hover{background:var(--ghost-hover)}
  #cc-root button:active:not(:disabled){transform:scale(.97)}
  #cc-root button:disabled{opacity:var(--cds-opacity-disabled,.4);cursor:default}
  #cc-root button.primary{background:var(--brand);border-color:transparent;color:var(--on-brand);font-weight:500}
  #cc-root button.primary:hover:not(:disabled){background:var(--brand-hi)}
  #cc-root button.attention{background:var(--warn-tint);border-color:var(--warn);color:var(--warn-text);font-weight:500}
  #cc-root button.attention:hover:not(:disabled){background:var(--warn-tint);border-color:var(--warn-text)}
  #cc-root button.danger{background:var(--danger);border-color:transparent;color:var(--on-danger);font-weight:500}
  #cc-root button.danger:hover:not(:disabled){background:var(--danger-hi)}
  #cc-root button.danger:disabled{background:var(--disabled);border-color:var(--line);color:var(--muted);opacity:1}
  #cc-root button.ghost{border-color:transparent;color:var(--muted)}
  #cc-root button.ghost:hover:not(:disabled){color:var(--text)}
  #cc-root button.icon{width:32px;padding:0;display:inline-grid;place-items:center}
  #cc-root .big{height:40px;padding:0 20px;font-size:14px}

  /* шапка: название — антропиковский serif, как заголовки страниц Claude */
  #cc-head{display:flex;align-items:center;gap:12px;padding:12px 12px 12px 20px;border-bottom:1px solid var(--line-soft)}
  #cc-head h1{all:unset;font-family:var(--serif);font-size:20px;font-weight:var(--cds-prose-weight-heading-serif,520);letter-spacing:-.01em}
  #cc-stats{color:var(--muted);font-size:13px;font-variant-numeric:tabular-nums;margin-right:auto}
  #cc-head select#cc-lang{width:auto;max-width:170px;border-color:transparent;background:transparent;color:var(--muted)}
  #cc-head select#cc-lang:hover{color:var(--text);background:var(--ghost-hover)}
  #cc-root #cc-donate{color:var(--brand-text)}
  #cc-root #cc-donate:hover{background:var(--brand-tint)}
  .cc-badge{display:inline-block;margin-left:6px;padding:0 6px;border-radius:9px;background:var(--warn);color:var(--on-warn);font-size:11px;line-height:17px;font-weight:600}

  #cc-body{display:flex;flex:1;min-height:0}

  /* фильтры */
  #cc-side{width:340px;display:flex;flex-direction:column;border-right:1px solid var(--line-soft);background:var(--surface)}
  #cc-presetbar{display:flex;gap:6px;padding:12px;border-bottom:1px solid var(--line-soft)}
  #cc-presetbar select{flex:1;min-width:0}
  #cc-activebar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px 6px 20px;border-bottom:1px solid var(--line-soft);color:var(--muted);font-size:13px;font-variant-numeric:tabular-nums}
  #cc-activebar[hidden]{display:none}
  #cc-activebar button{height:28px}
  #cc-filters{flex:1;overflow:auto;padding:4px 8px 12px;font-size:13px}
  #cc-filters details{margin-top:2px}
  #cc-filters summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:8px;padding:7px 8px;border-radius:var(--r);font-weight:500;color:var(--text)}
  #cc-filters summary::-webkit-details-marker{display:none}
  #cc-filters summary::before{content:"";width:6px;height:6px;border-right:1.5px solid var(--muted);border-bottom:1.5px solid var(--muted);transform:rotate(-45deg);transition:transform var(--fast) ease-out;margin:0 2px}
  #cc-filters details[open] summary::before{transform:rotate(45deg)}
  #cc-filters summary:hover{background:var(--ghost-hover)}
  #cc-filters summary .cnt{margin-left:auto;min-width:18px;text-align:center;padding:0 5px;border-radius:9px;background:var(--brand-tint);color:var(--brand-text);font-size:11px;line-height:18px;font-weight:600;font-variant-numeric:tabular-nums}
  .cc-f{margin:2px 0 2px 6px;padding:5px 8px;border-radius:var(--r);border:1px solid transparent}
  .cc-f.on{background:var(--card);border-color:var(--line-soft)}
  .cc-f>label.t{display:flex;gap:8px;align-items:center;cursor:pointer;text-wrap:pretty}
  .cc-f:not(.on)>label.t{color:var(--muted)}
  .cc-f .ctl{display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center;margin:6px 0 2px 24px;color:var(--muted)}
  .cc-f:not(.on) .ctl{display:none}
  #cc-root input[type=checkbox],#cc-root input[type=radio]{accent-color:var(--brand);width:15px;height:15px;margin:0;cursor:pointer}
  #cc-root input[type=number],#cc-root input[type=date],#cc-root input[type=text],#cc-root textarea{
    font:inherit;font-size:13px;color:var(--text);background:var(--cds-fill-field,rgba(255,255,255,.05));border:1px solid var(--line-soft);border-radius:6px;padding:4px 6px;font-variant-numeric:tabular-nums}
  #cc-root input[type=number]{width:76px}
  #cc-root textarea{width:100%;min-height:48px;resize:vertical}
  #cc-root input:focus,#cc-root textarea:focus{border-color:var(--focus);outline:none}
  .cc-chips{display:flex;flex-wrap:wrap;gap:4px}
  .cc-chips label{padding:2px 9px;border-radius:12px;border:1px solid var(--line);color:var(--muted);cursor:pointer;white-space:nowrap;transition:background-color var(--fast),border-color var(--fast),color var(--fast)}
  .cc-chips label:hover{background:var(--ghost-hover)}
  .cc-chips label:has(input:checked){background:var(--brand-tint);border-color:var(--brand);color:var(--text)}
  .cc-chips input{position:absolute;opacity:0;pointer-events:none}
  .cc-chips label:has(input:focus-visible){outline:2px solid var(--focus);outline-offset:1px}
  .cc-hint{color:var(--faint);font-size:12px}
  #cc-root #cc-clear{margin:8px 0 4px;height:28px;padding:0 8px;font-size:12px;color:var(--muted)}
  .cc-note{color:var(--faint);font-size:12px;padding:10px 8px 0;text-wrap:pretty}

  /* таблица */
  #cc-main{flex:1;min-width:0;display:flex;flex-direction:column}
  #cc-tools{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--line-soft);color:var(--muted);font-size:13px}
  #cc-tools label{display:flex;gap:6px;align-items:center;cursor:pointer}
  #cc-list{overflow:auto;flex:1;position:relative;font-size:13px}
  #cc-list table{border-collapse:separate;border-spacing:0;table-layout:fixed}
  #cc-list th,#cc-list td{padding:7px 8px;border-bottom:1px solid var(--line-soft);text-align:left;vertical-align:top;overflow:hidden;text-overflow:ellipsis}
  #cc-list th{position:sticky;top:0;z-index:1;background:var(--bg);color:var(--muted);font-weight:500;font-size:12px;white-space:nowrap;cursor:pointer;user-select:none}
  #cc-list th:hover,#cc-list th.sorted{color:var(--text)}
  #cc-list td{font-variant-numeric:tabular-nums;color:var(--muted)}
  #cc-list td.n,#cc-list th.n{text-align:right;white-space:nowrap}
  #cc-list tbody tr{transition:background-color var(--fast)}
  #cc-list tbody tr:hover td{background:var(--ghost-hover)}
  #cc-list tr.sel td:first-child{box-shadow:inset 2px 0 0 var(--brand)}
  #cc-list tr.prot td{opacity:.55}
  #cc-list a{color:var(--text);text-decoration:none;font-weight:500}
  #cc-list a:hover{text-decoration:underline;text-underline-offset:2px;text-decoration-color:var(--faint)}
  #cc-list .first{color:var(--faint);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:1px}
  #cc-list .star{color:var(--warn)}
  #cc-list th.drag-over{box-shadow:inset 2px 0 0 var(--focus)}
  #cc-list th .rs{position:absolute;right:0;top:0;bottom:0;width:6px;cursor:col-resize}
  #cc-list th .rs:hover{background:var(--line)}
  .cc-more{color:var(--faint);padding:12px 16px}
  #cc-root button.cc-eye{width:24px;height:24px;padding:0;margin:-3px 4px 0 -4px;vertical-align:middle;display:inline-grid;place-items:center;border-color:transparent;color:var(--faint);opacity:0}
  #cc-list tr:hover .cc-eye,#cc-root .cc-eye:focus-visible,#cc-root .cc-eye.on{opacity:1}
  #cc-root button.cc-eye:hover,#cc-root .cc-eye.on{color:var(--text);background:var(--ghost-hover)}

  /* превью диалога */
  #cc-peek{position:fixed;z-index:100001;width:min(560px,calc(100vw - 48px));max-height:min(70vh,640px);display:flex;flex-direction:column;
    background:var(--popover);border:1px solid var(--line);border-radius:var(--r-card);box-shadow:0 16px 48px rgba(0,0,0,.35);animation:cc-pop var(--fast) ease-out}
  #cc-peek header{display:flex;align-items:baseline;gap:10px;padding:12px 14px 10px;border-bottom:1px solid var(--line-soft)}
  #cc-peek header b{font-family:var(--serif);font-weight:var(--cds-prose-weight-heading-serif,520);font-size:16px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #cc-peek header span{color:var(--faint);font-size:12px;white-space:nowrap}
  #cc-peek header a{color:var(--muted);font-size:12px;white-space:nowrap}
  #cc-peek .body{overflow:auto;padding:12px 14px 14px;display:flex;flex-direction:column;gap:10px;font-size:13px}
  #cc-peek .m{white-space:pre-wrap;word-break:break-word;text-wrap:pretty}
  #cc-peek .m.h{align-self:flex-end;max-width:85%;background:var(--cds-bg-user-message,rgba(255,255,255,.05));border-radius:var(--r-card);padding:8px 12px}
  #cc-peek .m.a{color:var(--text)}
  #cc-peek .m pre{white-space:pre-wrap;font:12px/1.45 var(--font-anthropic-mono,ui-monospace,monospace);background:var(--cds-fill-field,rgba(255,255,255,.05));border-radius:6px;padding:8px 10px;margin:6px 0}
  #cc-peek .meta{color:var(--faint);font-size:12px}
  #cc-peek code{font:12px var(--font-anthropic-mono,ui-monospace,monospace);background:var(--cds-fill-field,rgba(255,255,255,.05));border-radius:4px;padding:1px 4px}
  #cc-peek .m b{font-weight:600}
  #cc-peek .cut{color:var(--faint)}

  /* пустые состояния */
  .cc-empty{position:absolute;inset:0;display:grid;place-items:center;padding:24px}
  .cc-empty>div{max-width:440px;text-align:center}
  .cc-empty h2{all:unset;display:block;font-family:var(--serif);font-size:24px;font-weight:var(--cds-prose-weight-heading-serif,520);margin-bottom:10px;text-wrap:balance}
  .cc-empty p{color:var(--muted);margin:0 0 20px;text-wrap:pretty}

  /* нижняя полоса действий */
  #cc-foot{display:flex;align-items:center;gap:8px;padding:10px 12px 10px 20px;border-top:1px solid var(--line-soft);position:relative}
  #cc-status{margin-right:auto;color:var(--muted);font-size:13px;font-variant-numeric:tabular-nums;text-wrap:pretty}
  #cc-status b{color:var(--text);font-weight:600}
  #cc-progress{position:absolute;left:0;top:-2px;height:4px;width:0;background:var(--brand);border-radius:0 2px 2px 0;transition:width var(--base) ease-out}
  #cc-foot::before{content:"";position:absolute;left:0;right:0;top:-2px;height:4px;background:var(--line-soft);opacity:0;transition:opacity var(--fast)}
  #cc-foot.busy::before{opacity:1}
  #cc-bk{display:flex;align-items:center;gap:6px;color:var(--muted);font-size:13px;cursor:pointer;margin-right:4px;white-space:nowrap}

  /* меню и диалоги — поповеры Claude */
  #cc-menu{position:fixed;z-index:100001;background:var(--popover);border:1px solid var(--line);border-radius:var(--r-card);padding:4px;min-width:220px;max-height:70vh;overflow:auto;font-size:13px;
    box-shadow:0 12px 32px rgba(0,0,0,.3);animation:cc-pop var(--fast) ease-out}
  @keyframes cc-pop{from{opacity:0;transform:translateY(-4px)}}
  #cc-menu div{padding:6px 10px;border-radius:6px;cursor:pointer;white-space:nowrap}
  #cc-menu div:hover{background:var(--ghost-hover)}
  #cc-menu .h{color:var(--faint);cursor:default;font-size:12px;padding-top:8px}
  #cc-menu .h:hover{background:none}
  #cc-menu hr{border:0;border-top:1px solid var(--line);margin:4px 0}
  #cc-dialog{position:absolute;inset:0;z-index:100002;display:grid;place-items:center;background:var(--backdrop);animation:cc-fade var(--fast) ease-out}
  @keyframes cc-fade{from{opacity:0}}
  #cc-dialog form{width:min(440px,calc(100% - 32px));background:var(--popover);border:1px solid var(--line);border-radius:var(--r-panel);padding:20px;box-shadow:0 24px 64px rgba(0,0,0,.35)}
  #cc-dialog h3{all:unset;display:block;font-family:var(--serif);font-size:20px;font-weight:var(--cds-prose-weight-heading-serif,520);margin-bottom:8px}
  #cc-dialog p{color:var(--muted);margin:0 0 16px;text-wrap:pretty;white-space:pre-line}
  #cc-dialog input{width:100%;margin-bottom:16px}
  #cc-dialog .row{display:flex;justify-content:flex-end;gap:8px}`;

  const root = document.createElement('div');
  root.id = 'cc-root';
  root.innerHTML = `
    <style>${css.replace(/\/\*[\s\S]*?\*\//g, '')}</style>
    <div id="cc-head">
      <h1>Claude Cleaner with Filters</h1>
      <span id="cc-stats"></span>
      <button id="cc-donate" class="ghost" data-i18n="donate" data-i18n-title="donateTip"></button>
      <select id="cc-lang" class="ghost" data-i18n-aria="language"></select>
      <button id="cc-scan" class="primary"></button>
      <button id="cc-close" class="ghost icon" data-i18n-title="closeTip" data-i18n-aria="close">✕</button>
    </div>
    <div id="cc-body">
      <aside id="cc-side">
        <div id="cc-presetbar">
          <select id="cc-preset" data-i18n-aria="presetAria"></select>
          <button id="cc-save-preset" class="icon" data-i18n-title="savePresetTip" data-i18n-aria="savePresetAria">＋</button>
          <button id="cc-del-preset" class="icon" data-i18n-title="delPresetTip" data-i18n-aria="delPresetAria">🗑</button>
        </div>
        <div id="cc-activebar" hidden><span id="cc-active-n"></span><button id="cc-reset" class="ghost" data-i18n="resetFilters"></button></div>
        <div id="cc-filters"></div>
      </aside>
      <section id="cc-main">
        <div id="cc-tools">
          <label><input type="checkbox" id="cc-only" checked> <span data-i18n="onlyMatches"></span></label>
          <span style="margin-left:auto"></span>
          <button id="cc-cols" data-i18n="columns" data-i18n-title="columnsTip"></button>
        </div>
        <div id="cc-list"></div>
      </section>
    </div>
    <div id="cc-foot">
      <div id="cc-progress"></div>
      <span id="cc-status"></span>
      <label id="cc-bk" data-i18n-title="backupToggleTip"><input type="checkbox" id="cc-backup"> <span data-i18n="backupToggle"></span></label>
      <button id="cc-export" data-i18n="export" data-i18n-title="exportTip"></button>
      <button id="cc-del" class="danger" disabled></button>
    </div>`;

  const $ = (s) => root.querySelector(s);
  const status = (html) => { $('#cc-status').innerHTML = html; };
  // статичные подписи разметки: data-i18n (текст), data-i18n-title, data-i18n-aria
  function applyStatic() {
    root.setAttribute('lang', bcp());
    for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
    for (const el of root.querySelectorAll('[data-i18n-title]')) el.title = t(el.dataset.i18nTitle);
    for (const el of root.querySelectorAll('[data-i18n-aria]')) el.setAttribute('aria-label', t(el.dataset.i18nAria));
  }
  const progress = (p) => {
    $('#cc-progress').style.width = p == null ? '0' : Math.max(1, Math.round(p * 100)) + '%';
    $('#cc-foot').classList.toggle('busy', p != null);
  };
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // Свой диалог: системные confirm/prompt выглядят чужеродно и блокируют страницу.
  function dialog({ title, text = '', input = null, ok = 'OK', cancel = t('cancel'), danger = false }) {
    return new Promise((resolve) => {
      root.querySelector('#cc-dialog')?.remove();
      const d = document.createElement('div');
      d.id = 'cc-dialog';
      d.innerHTML = `<form role="dialog" aria-modal="true"><h3></h3>${text ? '<p></p>' : ''}${input !== null ? '<input type="text">' : ''}
        <div class="row"><button type="button" data-act="cancel">${esc(cancel)}</button><button type="submit" class="${danger ? 'danger' : 'primary'}">${esc(ok)}</button></div></form>`;
      d.querySelector('h3').textContent = title;
      if (text) d.querySelector('p').textContent = text;
      const inp = d.querySelector('input');
      if (inp) inp.value = input;
      const done = (v) => { d.remove(); resolve(v); };
      d.querySelector('form').onsubmit = (e) => { e.preventDefault(); done(inp ? inp.value : true); };
      d.querySelector('[data-act=cancel]').onclick = () => done(inp ? null : false);
      d.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(inp ? null : false); } });
      d.addEventListener('mousedown', (e) => { if (e.target === d) done(inp ? null : false); });
      root.appendChild(d);
      // у разрушительного действия фокус на «Отмена», чтобы Enter ничего не удалил случайно
      (inp || d.querySelector(danger ? '[data-act=cancel]' : 'button[type=submit]')).focus();
      if (inp) inp.select();
    });
  }

  function chips(id, prop, options, selected, show = (v) => v) {
    return `<div class="cc-chips">${options.map((o) => `<label><input type="checkbox" data-f="${id}" data-p="${prop}" data-v="${esc(o)}" ${selected.includes(o) ? 'checked' : ''}>${esc(show(o))}</label>`).join('')}</div>`;
  }

  function renderFilters() {
    const n = activeCount();
    $('#cc-activebar').hidden = !n;
    $('#cc-active-n').textContent = n ? t('activeN', { n }) : '';
    const openCats = new Set([...root.querySelectorAll('#cc-filters details[open]')].map((d) => d.dataset.cat));
    const first = !$('#cc-filters').children.length;
    $('#cc-filters').innerHTML = CATS.map((cat) => {
      const active = cat.items.filter((d) => state.f[d.id].on).length;
      const open = first ? active > 0 || cat.id === 'size' : openCats.has(cat.id);
      return `<details data-cat="${cat.id}" ${open ? 'open' : ''}><summary>${esc(t('cat.' + cat.id))}${active ? `<span class="cnt">${active}</span>` : ''}</summary>
        ${cat.items.map((d) => {
          const c = state.f[d.id];
          let ctl = '';
          if (d.type === 'range') ctl = `${esc(t('range.from'))} <input type="number" min="0" data-f="${d.id}" data-p="min" value="${esc(c.min)}"> ${esc(t('range.to'))} <input type="number" min="0" data-f="${d.id}" data-p="max" value="${esc(c.max)}">`;
          if (d.type === 'date') ctl = `${esc(t('date.from'))} <input type="date" data-f="${d.id}" data-p="from" value="${esc(c.from)}"> ${esc(t('date.to'))} <input type="date" data-f="${d.id}" data-p="to" value="${esc(c.to)}">`;
          if (d.type === 'tri') ctl = `<label><input type="radio" name="tri-${d.id}" data-f="${d.id}" data-p="val" value="without" ${c.val === 'without' ? 'checked' : ''}> ${esc(t('tri.without'))}</label>
            <label><input type="radio" name="tri-${d.id}" data-f="${d.id}" data-p="val" value="with" ${c.val === 'with' ? 'checked' : ''}> ${esc(t('tri.with'))}</label>`;
          if (d.type === 'words') ctl = `<textarea data-f="${d.id}" data-p="words" placeholder="${esc(t('words.placeholder'))}">${esc(c.words)}</textarea>
            <span class="cc-hint">${esc(t('words.where'))}</span>${chips(d.id, 'where', WHERE, c.where, (w) => t('where.' + w))}
            <label><input type="checkbox" data-f="${d.id}" data-p="all" ${c.all ? 'checked' : ''}> ${esc(t('words.all'))}</label>
            <label><input type="checkbox" data-f="${d.id}" data-p="regex" ${c.regex ? 'checked' : ''}> ${esc(t('words.regex'))}</label>`;
          if (d.type === 'multi') {
            const opts = d.options();
            ctl = opts.length ? chips(d.id, 'sel', opts, c.sel, d.show) : `<span class="cc-hint">${esc(t('multi.afterScan'))}</span>`;
          }
          return `<div class="cc-f ${c.on ? 'on' : ''}"><label class="t"><input type="checkbox" data-f="${d.id}" data-p="on" ${c.on ? 'checked' : ''}>${esc(t('f.' + d.id))}</label><div class="ctl">${ctl}</div></div>`;
        }).join('')}</details>`;
    }).join('') + `<p class="cc-note">${esc(t('filtersNote'))}</p><button id="cc-clear" class="ghost">${esc(t('clearCache'))}</button>`;
  }

  function onFilterInput(e) {
    const el = e.target, id = el.dataset.f, p = el.dataset.p;
    if (!id) return;
    const c = state.f[id];
    if (p === 'on' || p === 'all' || p === 'regex') c[p] = el.checked;
    else if (p === 'sel' || p === 'where') {
      const v = el.dataset.v;
      const set = new Set(c[p]);
      el.checked ? set.add(v) : set.delete(v);
      c[p] = [...set];
    } else c[p] = el.value;
    saveJSON(LS_FILTERS, state.f);
    $('#cc-preset').value = '';
    if (p === 'on' || el.type === 'checkbox' || el.type === 'radio') renderFilters();
    renderTable();
  }
  $('#cc-filters').addEventListener('input', onFilterInput);
  $('#cc-filters').addEventListener('click', async (e) => {
    if (e.target.id !== 'cc-clear' || state.scanning || state.deleting) return;
    if (!(await dialog({ title: t('clearCacheTitle'), text: t('clearCacheText'), ok: t('clearCacheOk'), danger: true }))) return;
    try { state.db?.close(); } catch {}
    state.db = null;
    await new Promise((r) => { const q = indexedDB.deleteDatabase('claudeCleaner'); q.onsuccess = q.onerror = q.onblocked = () => r(); });
    state.rows = []; state.cached = 0; state.pending = 0; peekCache.clear(); closePeek();
    state.manualOn.clear(); state.manualOff.clear();
    renderFilters(); renderTable(); status(esc(t('cacheCleared')));
  });

  function renderPresets() {
    const own = loadJSON(LS_PRESETS) || {};
    const cur = $('#cc-preset').value;
    $('#cc-preset').innerHTML = `<option value="">${esc(t('choosePreset'))}</option>
      <optgroup label="${esc(t('presetsBuiltin'))}">${Object.keys(BUILTIN_PRESETS).map((n) => `<option value="b:${n}">${esc(t('preset.' + n))}</option>`).join('')}</optgroup>
      ${Object.keys(own).length ? `<optgroup label="${esc(t('presetsMine'))}">${Object.keys(own).map((n) => `<option value="u:${esc(n)}">${esc(n)}</option>`).join('')}</optgroup>` : ''}`;
    $('#cc-preset').value = cur;
  }
  $('#cc-preset').onchange = (e) => {
    const v = e.target.value; if (!v) return;
    const name = v.slice(2);
    state.f = v[0] === 'b' ? withPatch(BUILTIN_PRESETS[name]) : { ...blankFilters(), ...structuredClone((loadJSON(LS_PRESETS) || {})[name]) };
    state.manualOn.clear(); state.manualOff.clear();
    saveJSON(LS_FILTERS, state.f);
    renderFilters(); renderTable();
    e.target.value = v;
  };
  $('#cc-save-preset').onclick = async () => {
    const name = (await dialog({ title: t('savePresetTitle'), text: t('savePresetText'), input: '', ok: t('save') }) || '').trim(); if (!name) return;
    const own = loadJSON(LS_PRESETS) || {}; own[name] = state.f; saveJSON(LS_PRESETS, own);
    renderPresets(); $('#cc-preset').value = 'u:' + name;
  };
  $('#cc-del-preset').onclick = () => {
    const v = $('#cc-preset').value; if (!v.startsWith('u:')) return;
    const own = loadJSON(LS_PRESETS) || {}; delete own[v.slice(2)]; saveJSON(LS_PRESETS, own); renderPresets();
  };
  $('#cc-reset').onclick = () => { state.f = blankFilters(); state.manualOn.clear(); state.manualOff.clear(); saveJSON(LS_FILTERS, state.f); renderFilters(); renderTable(); };
  $('#cc-only').onchange = (e) => { state.onlyMatches = e.target.checked; renderTable(); };

  // ======================= колонки таблицы =======================
  // Любую колонку можно показать, убрать, заменить, переименовать, передвинуть и растянуть.
  const EYE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const num = (k, zeroBlank = true) => (r) => (zeroBlank && !r[k] ? '' : r[k]);
  const yes = (k) => (r) => (r[k] ? '✓' : '');
  const COL_DEFS = {
    name:       { w: 380, text: true, sort: (r) => r.name.toLowerCase(),
                  html: (r) => `${r.starred ? `<span class="star" title="${esc(t('starTip'))}">★</span> ` : ''}${r.projectName !== NO_PROJECT ? `<span title="${esc(r.projectName)}">📁</span> ` : ''}<button class="cc-eye" data-peek="${esc(r.uuid)}" aria-label="${esc(t('peekAria'))}" title="${esc(t('peekTip'))}">${EYE}</button><a href="/chat/${esc(r.uuid)}" target="_blank">${esc(r.name || t('untitled'))}</a><div class="first">${esc(r.first)}</div>` },
    human:      { w: 95, v: num('human', false) },
    assistant:  { w: 90, v: num('assistant', false) },
    total:      { w: 60, v: num('total', false) },
    humanChars: { w: 90, v: num('humanChars', false) },
    asstChars:  { w: 90, v: num('asstChars', false) },
    chars:      { w: 90, v: num('chars', false) },
    firstLen:   { w: 90, v: num('firstLen', false) },
    avgHuman:   { w: 90, v: num('avgHuman', false) },
    maxAsst:    { w: 95, v: num('maxAsst', false) },
    branches:   { w: 60, v: num('branches') },
    files:      { w: 55, v: num('files') },
    images:     { w: 70, v: num('images') },
    codeBlocks: { w: 50, v: num('codeBlocks') },
    fileTools:  { w: 80, v: num('fileTools') },
    toolCalls:  { w: 85, v: num('toolCalls'), title: (r) => r.toolNames.join(', ') },
    web:        { w: 50, v: num('web') },
    browser:    { w: 65, v: num('browser') },
    mcp:        { w: 50, v: num('mcp') },
    thinking:   { w: 70, v: num('thinking') },
    links:      { w: 60, v: num('links') },
    unanswered: { w: 80, v: yes('unanswered') },
    dup:        { w: 60, v: yes('dup') },
    unread:     { w: 85, v: yes('unread') },
    spanMin:    { w: 85, v: num('spanMin', false) },
    idleDays:   { w: 110, v: num('idleDays', false) },
    model:      { w: 120, text: true, v: (r) => r.model.replace(/^claude-/, '') },
    projectName:{ w: 140, text: true, v: (r) => (r.projectName === NO_PROJECT ? '' : r.projectName) },
    lang:       { w: 80, text: true, v: (r) => t('script.' + r.lang) },
    created_at: { w: 95, v: (r) => (r.created_at || '').slice(0, 10) },
    updated_at: { w: 95, v: (r) => (r.updated_at || '').slice(0, 10) },
  };
  const DEFAULT_COLS = ['name', 'human', 'assistant', 'humanChars', 'asstChars', 'files', 'codeBlocks', 'toolCalls', 'model', 'updated_at']
    .map((key) => ({ key, w: COL_DEFS[key].w }));
  // сохранённый набор: [{key, w, label?}] — label задаёт пользователь
  const defaultCols = () => DEFAULT_COLS.map((c) => ({ ...c }));
  state.cols = (loadJSON(LS_COLS) || defaultCols()).filter((c) => c && Object.hasOwn(COL_DEFS, c.key) && Number.isFinite(c.w));
  if (!state.cols.length) state.cols = defaultCols();
  const saveCols = () => saveJSON(LS_COLS, state.cols);
  const defLabel = (k) => t('col.' + k);
  const colTip = (k) => (I18N[lang]?.['colTip.' + k] ?? I18N.en?.['colTip.' + k] ? t('colTip.' + k) : defLabel(k));
  const colLabel = (c) => c.label || defLabel(c.key);
  const sortVal = (r, k) => (COL_DEFS[k]?.sort ? COL_DEFS[k].sort(r) : r[k]);

  function renderTable() {
    const matched = new Set();
    const now = Date.now();
    for (const r of state.rows) r.idleDays = Math.floor((now - new Date(r.updated_at)) / 864e5);
    for (const r of state.rows) if (matches(r)) matched.add(r.uuid);
    state.selected = new Set();
    for (const r of state.rows) {
      if (r.starred) continue;
      const on = state.manualOn.has(r.uuid) || (matched.has(r.uuid) && !state.manualOff.has(r.uuid));
      if (on) state.selected.add(r.uuid);
    }
    let rows = state.onlyMatches ? state.rows.filter((r) => matched.has(r.uuid) || state.manualOn.has(r.uuid)) : state.rows.slice();
    const k = state.sortKey, dir = state.sortDir;
    rows.sort((a, b) => { const x = sortVal(a, k), y = sortVal(b, k); return (x > y ? 1 : x < y ? -1 : 0) * dir; });
    const shown = rows.slice(0, MAX_ROWS);
    state.shown = new Set(shown.map((r) => r.uuid));
    if (!state.rows.length) { $('#cc-list').innerHTML = emptyState(); updateCount(0); return; }
    if (!rows.length) {
      const a = effectiveCount();
      $('#cc-list').innerHTML = `<div class="cc-empty"><div><h2>${esc(t(a ? 'nothingMatched' : 'pickPreset'))}</h2>
        <p>${esc(t(a ? 'nothingMatchedHint' : 'pickPresetHint'))}</p></div></div>`;
      updateCount(matched.size); return;
    }
    const totalW = 34 + state.cols.reduce((s, c) => s + c.w, 0);
    $('#cc-list').innerHTML = `<table style="width:max(${totalW}px,100%)"><colgroup><col style="width:34px">${state.cols.map((c) => `<col style="width:${c.key === 'name' ? 'auto' : c.w + 'px'}">`).join('')}</colgroup>
      <thead><tr><th><input type="checkbox" id="cc-all" title="${esc(t('allVisible'))}"></th>
      ${state.cols.map((c, i) => `<th data-k="${c.key}" data-i="${i}" draggable="true" class="${COL_DEFS[c.key].text || COL_DEFS[c.key].html ? '' : 'n'} ${state.sortKey === c.key ? 'sorted' : ''}" title="${esc(t('thTip', { label: colTip(c.key) }))}">${esc(colLabel(c))}${state.sortKey === c.key ? (state.sortDir > 0 ? ' ▲' : ' ▼') : ''}<span class="rs" data-i="${i}"></span></th>`).join('')}</tr></thead><tbody>
      ${shown.map((r) => {
        const sel = state.selected.has(r.uuid);
        return `<tr class="${r.starred ? 'prot' : ''} ${sel ? 'sel' : ''}">
          <td><input type="checkbox" data-u="${esc(r.uuid)}" ${sel ? 'checked' : ''} ${r.starred ? 'disabled' : ''}></td>
          ${state.cols.map((c) => {
            const d = COL_DEFS[c.key];
            if (d.html) return `<td>${d.html(r)}</td>`;
            return `<td class="${d.text ? '' : 'n'}"${d.title ? ` title="${esc(d.title(r))}"` : ''}>${esc(d.v(r))}</td>`;
          }).join('')}</tr>`;
      }).join('')}</tbody></table>
      ${rows.length > MAX_ROWS ? `<p class="cc-more">${esc(t('moreRows', { shown: MAX_ROWS, total: rows.length }))}</p>` : ''}`;
    updateCount(matched.size);
  }

  // ---------- превью диалога ----------
  // Показывает текущую ветку переписки (как на сайте), без открытия чата.
  const peekCache = new Map();
  let peekTimer = null, peekHideTimer = null, peekPinned = false, peekFor = null;
  async function loadPeek(u) {
    if (!peekCache.has(u)) peekCache.set(u, api(fullUrl(state.org || await getOrg(), u)).catch((e) => { peekCache.delete(u); throw e; }));
    return peekCache.get(u);
  }
  function mainBranch(full) {
    const msgs = full.chat_messages || [];
    const by = new Map(msgs.map((m) => [m.uuid, m]));
    let cur = by.get(full.current_leaf_message_uuid);
    if (!cur) return msgs.slice().sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    const path = [];
    while (cur) { path.push(cur); cur = by.get(cur.parent_message_uuid); }
    return path.reverse();
  }
  function renderText(t, limit) {
    const cut = t.length > limit;
    const parts = (cut ? t.slice(0, limit) : t).split('```');
    const inline = (t) => esc(t)
      .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
      .replace(/`([^`\n]+)`/g, '<code>$1</code>');
    return parts.map((p, i) => (i % 2 ? `<pre>${esc(p.replace(/^\w*\n/, ''))}</pre>` : inline(p))).join('') + (cut ? '<span class="cut"> …</span>' : '');
  }
  function peekHTML(r, full) {
    const msgs = mainBranch(full);
    const MAX = 30;
    const body = msgs.slice(0, MAX).map((m) => {
      const human = m.sender === 'human';
      const t = msgText(m).trim();
      const tools = (m.content || []).filter((p) => p.type === 'tool_use').map((p) => p.name);
      const files = [...(m.attachments || []), ...(m.files || []), ...(m.files_v2 || [])].map((f) => f.file_name).filter(Boolean);
      const meta = [files.length ? `📎 ${files.join(', ')}` : '', tools.length ? `🔧 ${[...new Set(tools)].join(', ')}` : ''].filter(Boolean).join('  ');
      return `<div class="m ${human ? 'h' : 'a'}">${t ? renderText(t, human ? 1500 : 1200) : ''}${meta ? `<div class="meta">${esc(meta)}</div>` : ''}</div>`;
    }).join('') + (msgs.length > MAX ? `<div class="meta">${esc(t('peekMore', { n: msgs.length - MAX }))}</div>` : '');
    return `<header><b>${esc(r.name || t('untitled'))}</b><span>${esc((r.updated_at || '').slice(0, 10))}</span><a href="/chat/${esc(r.uuid)}" target="_blank">${esc(t('openChat'))}</a></header>
      <div class="body">${body || `<div class="meta">${esc(t('noMessages'))}</div>`}</div>`;
  }
  function placePeek(box, anchor) {
    const a = anchor.getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight;
    let x = a.right + 8, y = a.top - 12;
    if (x + w > innerWidth - 12) x = Math.max(12, a.left - w - 8);
    if (y + h > innerHeight - 12) y = Math.max(12, innerHeight - h - 12);
    box.style.left = x + 'px'; box.style.top = y + 'px';
  }
  function closePeek() {
    clearTimeout(peekTimer); clearTimeout(peekHideTimer);
    root.querySelector('#cc-peek')?.remove();
    root.querySelectorAll('.cc-eye.on').forEach((b) => b.classList.remove('on'));
    peekPinned = false; peekFor = null;
  }
  async function openPeek(btn) {
    const u = btn.dataset.peek, r = state.rows.find((x) => x.uuid === u);
    if (!r) return;
    root.querySelector('#cc-peek')?.remove();
    root.querySelectorAll('.cc-eye.on').forEach((b) => b.classList.remove('on'));
    btn.classList.add('on'); peekFor = u;
    const box = document.createElement('div');
    box.id = 'cc-peek'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', t('peekAria'));
    box.innerHTML = `<header><b>${esc(r.name || t('untitled'))}</b></header><div class="body"><div class="meta">${esc(t('loading'))}</div></div>`;
    box.addEventListener('mouseenter', () => clearTimeout(peekHideTimer));
    box.addEventListener('mouseleave', () => { if (!peekPinned) peekHideTimer = setTimeout(closePeek, 250); });
    root.appendChild(box); placePeek(box, btn);
    try {
      const full = await loadPeek(u);
      if (peekFor !== u) return;
      box.innerHTML = peekHTML(r, full); placePeek(box, btn);
    } catch (e) {
      if (peekFor === u) box.querySelector('.body').innerHTML = `<div class="meta">${esc(t('peekFailed', { err: e.message }))}</div>`;
    }
  }
  $('#cc-list').addEventListener('mouseover', (e) => {
    const btn = e.target.closest?.('.cc-eye'); if (!btn || peekPinned) return;
    clearTimeout(peekHideTimer); clearTimeout(peekTimer);
    if (peekFor === btn.dataset.peek) return;
    peekTimer = setTimeout(() => openPeek(btn), 200);
  });
  $('#cc-list').addEventListener('mouseout', (e) => {
    const btn = e.target.closest?.('.cc-eye'); if (!btn || peekPinned) return;
    clearTimeout(peekTimer);
    peekHideTimer = setTimeout(closePeek, 250);
  });
  $('#cc-list').addEventListener('click', (e) => {
    const btn = e.target.closest?.('.cc-eye'); if (!btn) return;
    e.stopPropagation(); e.preventDefault();
    if (peekPinned && peekFor === btn.dataset.peek) { closePeek(); return; }
    clearTimeout(peekTimer); clearTimeout(peekHideTimer);
    openPeek(btn).then(() => { peekPinned = true; });
    peekPinned = true;
  }, true);
  root.addEventListener('mousedown', (e) => { if (peekPinned && !e.target.closest('#cc-peek,.cc-eye')) closePeek(); });
  $('#cc-list').addEventListener('scroll', () => { if (!peekPinned) closePeek(); });

  // ---------- контекстное меню колонок ----------
  function closeMenu() { root.querySelector('#cc-menu')?.remove(); }
  function openMenu(x, y, items) {
    closeMenu();
    const m = document.createElement('div');
    m.id = 'cc-menu';
    m.innerHTML = items.map((it, i) => it === '-' ? '<hr>' : it.head ? `<div class="h">${esc(it.head)}</div>` : `<div data-mi="${i}">${esc(it.label)}</div>`).join('');
    m.style.left = Math.min(x, innerWidth - 240) + 'px';
    m.style.top = Math.min(y, innerHeight - 200) + 'px';
    m.addEventListener('click', (e) => { const i = e.target.dataset.mi; if (i == null) return; closeMenu(); items[i].run(); });
    root.appendChild(m);
  }
  root.addEventListener('mousedown', (e) => { if (!e.target.closest('#cc-menu')) closeMenu(); });

  const unused = () => Object.keys(COL_DEFS).filter((k) => !state.cols.some((c) => c.key === k));
  function colMenu(x, y, idx) {
    const c = state.cols[idx];
    const items = [
      { label: t('renameCol'), run: async () => { const v = await dialog({ title: t('renameTitle'), text: t('renameText'), input: colLabel(c), ok: t('rename') }); if (v === null) return; c.label = v.trim() && v.trim() !== defLabel(c.key) ? v.trim() : undefined; saveCols(); renderTable(); } },
    ];
    if (state.cols.length > 1) items.push({ label: t('removeCol'), run: () => { state.cols.splice(idx, 1); saveCols(); renderTable(); } });
    const free = unused();
    if (free.length) {
      items.push('-', { head: t('replaceWith') }, ...free.map((k) => ({ label: defLabel(k), run: () => { state.cols[idx] = { key: k, w: COL_DEFS[k].w }; saveCols(); renderTable(); } })));
      items.push('-', { head: t('addRight') }, ...free.map((k) => ({ label: defLabel(k), run: () => { state.cols.splice(idx + 1, 0, { key: k, w: COL_DEFS[k].w }); saveCols(); renderTable(); } })));
    }
    openMenu(x, y, items);
  }
  $('#cc-list').addEventListener('contextmenu', (e) => {
    const th = e.target.closest('th[data-i]'); if (!th) return;
    e.preventDefault(); colMenu(e.clientX, e.clientY, +th.dataset.i);
  });
  $('#cc-cols').onclick = (e) => {
    const r = e.target.getBoundingClientRect();
    openMenu(r.left, r.bottom + 4, [
      { head: t('showCol') },
      ...unused().map((k) => ({ label: '+ ' + defLabel(k), run: () => { state.cols.push({ key: k, w: COL_DEFS[k].w }); saveCols(); renderTable(); } })),
      '-',
      { label: t('resetCols'), run: () => { state.cols = defaultCols(); saveCols(); renderTable(); } },
    ]);
  };

  // ---------- ширина ----------
  let resizing = null;
  $('#cc-list').addEventListener('mousedown', (e) => {
    if (!e.target.classList.contains('rs')) return;
    e.preventDefault(); e.stopPropagation();
    resizing = { i: +e.target.dataset.i, x: e.clientX, w: state.cols[+e.target.dataset.i].w };
  });
  document.addEventListener('mousemove', (e) => {
    if (!resizing) return;
    const w = Math.max(40, resizing.w + e.clientX - resizing.x);
    state.cols[resizing.i].w = w;
    const table = $('#cc-list table');
    if (table) {
      if (state.cols[resizing.i].key !== 'name') table.querySelectorAll('col')[resizing.i + 1].style.width = w + 'px';
      table.style.width = `max(${34 + state.cols.reduce((s, c) => s + c.w, 0)}px,100%)`;
    }
  });
  document.addEventListener('mouseup', () => { if (resizing) { resizing = null; saveCols(); justResized = true; setTimeout(() => { justResized = false; }, 0); } });
  let justResized = false;

  // ---------- перетаскивание ----------
  let dragFrom = null;
  $('#cc-list').addEventListener('dragstart', (e) => {
    const th = e.target.closest?.('th[data-i]'); if (!th || resizing) return;
    dragFrom = +th.dataset.i; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(dragFrom));
  });
  $('#cc-list').addEventListener('dragover', (e) => {
    const th = e.target.closest?.('th[data-i]'); if (!th || dragFrom === null) return;
    e.preventDefault();
    root.querySelectorAll('th.drag-over').forEach((t) => t.classList.remove('drag-over'));
    th.classList.add('drag-over');
  });
  $('#cc-list').addEventListener('drop', (e) => {
    const th = e.target.closest?.('th[data-i]'); if (!th || dragFrom === null) return;
    e.preventDefault();
    const to = +th.dataset.i;
    if (to !== dragFrom) { const [c] = state.cols.splice(dragFrom, 1); state.cols.splice(to, 0, c); saveCols(); }
    dragFrom = null; renderTable();
  });
  $('#cc-list').addEventListener('dragend', () => { dragFrom = null; root.querySelectorAll('th.drag-over').forEach((t) => t.classList.remove('drag-over')); });

  // Главное действие меняется по состоянию: скан → выбор фильтра → удаление; при новых чатах — обновление.
  function updateCount(matchedN) {
    const n = state.selected.size, total = state.rows.length;
    const del = $('#cc-del'), scan = $('#cc-scan');
    if (state.deleting) return;
    del.disabled = n === 0 || !!state.scanning;
    del.textContent = n ? t('deleteN', { n }) : t('delete');
    $('#cc-export').disabled = n === 0;
    const starred = state.rows.filter((r) => r.starred).length;
    $('#cc-stats').textContent = total ? t('stats', { chats: chats(total), n: starred }) : '';
    if (state.scanning) return;
    scan.className = !total ? 'primary' : state.pending ? 'attention' : '';
    scan.hidden = !total && !state.scanning;
    scan.innerHTML = !total ? esc(t('scan')) : state.pending ? `${esc(t('refresh'))}<span class="cc-badge">+${fmt(state.pending)}</span>` : esc(t('refresh'));
    scan.title = state.pending ? t('pendingTip', { n: state.pending }) : t('refreshTip');
    if (!total) { status(''); return; }
    if (!effectiveCount() && !n) { status(esc(t('statusPickPreset'))); return; }
    status(n ? t('statusToDelete', { chats: chats(n) }) + (matchedN != null ? t('statusMatchedTail', { n: matchedN }) : '') : t('statusMatched', { n: matchedN ?? 0 }));
  }

  function emptyState() {
    if (state.scanning) return `<div class="cc-empty"><div><h2>${esc(t('scanningH'))}</h2><p>${esc(t('scanningP'))}</p></div></div>`;
    return `<div class="cc-empty"><div><h2>${esc(t('startH'))}</h2>
      <p>${esc(t('startP'))}${state.cached ? ' ' + esc(t('startCached', { chats: chats(state.cached) })) : ''}</p>
      <button class="primary big" data-act="scan">${esc(t('startBtn'))}</button></div></div>`;
  }
  $('#cc-list').addEventListener('click', (e) => { if (e.target.dataset?.act === 'scan') $('#cc-scan').click(); });

  $('#cc-list').addEventListener('change', (e) => {
    if (e.target.id === 'cc-all') {
      for (const cb of $('#cc-list').querySelectorAll('input[data-u]:not(:disabled)')) {
        const u = cb.dataset.u;
        if (e.target.checked) { state.manualOn.add(u); state.manualOff.delete(u); } else { state.manualOff.add(u); state.manualOn.delete(u); }
      }
      renderTable(); return;
    }
    const u = e.target.dataset?.u; if (!u) return;
    if (e.target.checked) { state.manualOn.add(u); state.manualOff.delete(u); } else { state.manualOff.add(u); state.manualOn.delete(u); }
    e.target.closest('tr').classList.toggle('sel', e.target.checked);
    e.target.checked ? state.selected.add(u) : state.selected.delete(u);
    updateCount();
  });
  $('#cc-list').addEventListener('click', (e) => {
    if (justResized || e.target.classList.contains('rs')) return;
    const k = e.target.closest('th')?.dataset?.k; if (!k) return;
    state.sortDir = state.sortKey === k ? -state.sortDir : 1; state.sortKey = k; renderTable();
  });
  $('#cc-close').onclick = () => root.remove();

  // ======================= скан =======================
  // quick = true: таблица собирается только из кэша, содержимое чатов не читается.
  // Новые и изменённые чаты не попадают в таблицу, а подсвечиваются на кнопке «Обновить +N».
  $('#cc-scan').onclick = () => runScan(false);
  async function runScan(quick = false) {
    if (state.scanning) { if (!quick && !state.quick) { state.stop = true; $('#cc-scan').disabled = true; $('#cc-scan').textContent = t('stopping'); } return; }
    state.scanning = true; state.stop = false; state.quick = quick;
    let failed = false;
    $('#cc-del').disabled = true;   // удаление во время скана вернуло бы удалённые чаты в таблицу
    const btn = $('#cc-scan');
    btn.className = ''; btn.hidden = false; btn.textContent = quick ? t('loading') : t('stop'); btn.disabled = quick;
    if (!state.rows.length) $('#cc-list').innerHTML = emptyState();
    try {
      state.org = state.org || await getOrg();
      state.db = state.db || await idb();
      status(esc(t('listing'))); progress(0.02);
      const [convs, projects] = await Promise.all([listAll(state.org, (n) => status(esc(t('listingN', { n })))), listProjects(state.org)]);
      const projNames = Object.fromEntries(projects.map((p) => [p.uuid, p.name]));
      const cache = await cacheAll(state.db);
      const rows = [];
      let done = 0, errs = 0, fetched = 0, pending = 0;
      await pool(convs, CONCURRENCY, async (c) => {
        if (state.stop) return;
        try {
          let st = cache[c.uuid];
          if (!st || st.updated_at !== c.updated_at || st.v !== STATS_VERSION) {
            if (quick) { pending++; done++; return; }
            st = computeStats(c, await api(fullUrl(state.org, c.uuid)));
            cachePut(state.db, st); fetched++;
          }
          rows.push(makeRow(c, st, projNames));
        } catch (e) { errs++; console.warn('[cc]', c.uuid, e); }
        done++;
        if (done % 5 === 0 || done === convs.length) {
          progress(done / convs.length);
          status(t('reading', { done, total: convs.length }) + (fetched ? t('readingFetched', { n: fetched }) : '') + (errs ? t('readingErrs', { n: errs }) : ''));
        }
      });
      if (state.stop) {
        state.cached = Object.keys(cache).length + fetched;
        status(esc(t('scanStopped', { done, total: convs.length })));
      } else {
        const alive = new Set(convs.map((c) => c.uuid));
        for (const k of Object.keys(cache)) if (!alive.has(k)) cacheDel(state.db, k);
        markDuplicates(rows);
        state.rows = rows;
        state.pending = quick ? pending : 0;
        state.allModels = [...new Set(rows.map((r) => r.model))].sort();
        state.allProjects = [NO_PROJECT, ...new Set(rows.map((r) => r.projectName).filter((p) => p !== NO_PROJECT).sort())];
        const tc = {};
        rows.forEach((r) => r.toolNames.forEach((t) => { tc[t] = (tc[t] || 0) + 1; }));
        state.allTools = Object.keys(tc).sort((a, b) => tc[b] - tc[a]);
      }
    } catch (e) { failed = true; status(esc(t('scanFailed', { err: e.message }))); console.error(e); }
    state.scanning = false; progress(null);
    btn.disabled = false;
    const keep = state.stop || failed ? $('#cc-status').innerHTML : null;
    renderFilters(); renderTable();
    if (keep) status(keep);
    state.quick = false;
  }

  // Проверка новых чатов: лёгкий запрос первой страницы списка, без чтения содержимого.
  async function checkPending() {
    if (!state.rows.length || state.scanning || !root.isConnected) return;
    try {
      const page = await api(`/organizations/${state.org}/chat_conversations?limit=50&offset=0`);
      const known = new Map(state.rows.map((r) => [r.uuid, r.updated_at]));
      const n = page.filter((c) => known.get(c.uuid) !== c.updated_at).length;
      // смотрим только первые 50 — меньшее число не должно перетирать посчитанное быстрым сканом
      if (n > state.pending) { state.pending = n; updateCount(); }
    } catch {}
  }
  setInterval(checkPending, 60000);

  // ======================= бэкап и удаление =======================
  async function backup(uuids) {
    const out = [];
    await pool(uuids, CONCURRENCY, async (u) => {
      try { out.push(await api(fullUrl(state.org, u))); } catch (e) { out.push({ uuid: u, error: e.message }); }
      progress(out.length / uuids.length);
      if (out.length % 5 === 0 || out.length === uuids.length) status(t('backupProgress', { done: out.length, total: uuids.length }));
    });
    progress(null);
    const blob = new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `claude-backup-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    return out.filter((x) => !x.error).length;
  }

  $('#cc-export').onclick = async () => {
    if (!state.selected.size) return;
    status(esc(t('preparingBackup'))); const n = await backup([...state.selected]); status(esc(t('backupDone', { chats: chats(n) })));
  };

  $('#cc-del').onclick = async () => {
    if (state.scanning || state.deleting) return;
    const uuids = [...state.selected].filter((u) => !state.rows.find((r) => r.uuid === u)?.starred);
    if (!uuids.length) return;
    const withBackup = $('#cc-backup').checked;
    const hidden = uuids.filter((u) => !state.shown?.has(u)).length;
    const okDel = await dialog({ title: t('delTitle', { chats: chats(uuids.length) }), danger: true, ok: t('deleteN', { n: uuids.length }),
      text: t(withBackup ? 'delTextBackup' : 'delTextNoBackup') + (hidden ? ' ' + t('delHidden', { n: hidden }) : '') });
    if (!okDel) return;
    const del = $('#cc-del');
    const lock = (on) => { state.deleting = on; for (const id of ['#cc-del', '#cc-export', '#cc-scan', '#cc-backup', '#cc-clear']) $(id).disabled = on; };
    lock(true);
    // звезду могли поставить после скана, в другой вкладке: перечитываем список прямо перед удалением
    let skipped = 0;
    try {
      del.textContent = t('checking');
      const fresh = new Map((await listAll(state.org, () => {})).map((c) => [c.uuid, c]));
      const keep = uuids.filter((u) => fresh.has(u) && !fresh.get(u).is_starred);
      skipped = uuids.length - keep.length;
      uuids.splice(0, uuids.length, ...keep);
      for (const r of state.rows) if (fresh.get(r.uuid)?.is_starred) r.starred = true;
    } catch (e) { lock(false); updateCount(); status(esc(t('scanFailed', { err: e.message }))); return; }
    if (!uuids.length) { lock(false); renderTable(); status(esc(t('nothingLeft'))); return; }
    if (withBackup) del.textContent = t('preparingBackup');
    const saved = withBackup ? await backup(uuids) : uuids.length;
    if (withBackup && saved < uuids.length && !(await dialog({ title: t('backupIncompleteTitle'), danger: true, ok: t('deleteAnyway'),
      text: t('backupIncompleteText', { saved, total: uuids.length }) }))) { lock(false); updateCount(); return; }
    let ok = 0, fail = 0;
    const gone = new Set();
    await pool(uuids, 3, async (u) => {
      try { await api(`/organizations/${state.org}/chat_conversations/${u}`, { method: 'DELETE' }); ok++; gone.add(u); cacheDel(state.db, u); }
      catch (e) { fail++; console.warn('[cc] delete', u, e); }
      const left = uuids.length - ok - fail;
      progress((ok + fail) / uuids.length);
      del.textContent = left ? t('deletingN', { n: left }) : t('deleted');
      if ((ok + fail) % 5 === 0 || !left) status(t('deletingStatus', { done: ok + fail, total: uuids.length }));
    });
    state.rows = state.rows.filter((r) => !gone.has(r.uuid));
    // повторы считаются заново: оставшаяся копия больше не повтор
    for (const r of state.rows) r.dup = 0;
    markDuplicates(state.rows);
    gone.forEach((u) => { state.manualOn.delete(u); state.manualOff.delete(u); });
    lock(false); progress(null); renderTable();
    status(t('deletedStatus', { chats: chats(ok) }) + (fail ? esc(t('deletedFail', { n: fail })) : '') + (skipped ? esc(t('deletedSkipped', { n: skipped })) : '') + esc(t('deletedReload')));
  };

  // ======================= запуск =======================
  $('#cc-backup').checked = localStorage.getItem(LS_BACKUP) !== '0';
  $('#cc-backup').onchange = (e) => { try { localStorage.setItem(LS_BACKUP, e.target.checked ? '1' : '0'); } catch {} };
  $('#cc-lang').innerHTML = Object.keys(LANG_NAMES).filter((k) => I18N[k]).map((k) => `<option value="${k}">${LANG_NAMES[k]}</option>`).join('');
  $('#cc-lang').value = lang;
  $('#cc-lang').onchange = (e) => {
    lang = e.target.value;
    try { localStorage.setItem(LS_LANG, lang); } catch {}
    closePeek(); closeMenu(); applyStatic(); renderPresets(); renderFilters(); renderTable();
  };
  // из России Ko-fi неудобен, иностранцам неудобен Boosty — порядок по языку интерфейса
  $('#cc-donate').onclick = (e) => {
    const r = e.target.getBoundingClientRect();
    const order = lang === 'ru' ? ['boosty', 'kofi'] : ['kofi', 'boosty'];
    openMenu(r.left, r.bottom + 4, order.map((k) => ({ label: DONATE[k][0], run: () => window.open(DONATE[k][1], '_blank', 'noopener') })));
  };
  applyStatic(); renderPresets(); renderFilters(); renderTable();
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (root.querySelector('#cc-peek')) { closePeek(); return; }
    if (!root.querySelector('#cc-dialog,#cc-menu')) root.remove();
  });
  // При открытии панели таблица сразу собирается из кэша; полный скан нужен только для новых чатов.
  async function autoLoad() {
    if (state.rows.length || state.scanning) return checkPending();
    try {
      state.db = state.db || await idb();
      state.cached = Object.keys(await cacheAll(state.db)).length;
      if (state.cached) runScan(true); else renderTable();
    } catch { renderTable(); }
  }
  function show() { if (!root.isConnected) { document.body.appendChild(root); autoLoad(); } }
  window.__claudeCleaner = { show };

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg === 'cc-toggle') root.isConnected ? root.remove() : show();
    });
  } else if (typeof GM_info !== 'undefined') {
    const b = document.createElement('button');
    b.textContent = '🧹';
    b.title = 'Claude Cleaner with Filters';
    b.style.cssText = 'position:fixed;bottom:14px;right:14px;z-index:99998;font-size:18px;border-radius:50%;width:40px;height:40px;border:1px solid #555;background:#262624;cursor:pointer';
    b.onclick = show;
    document.body.appendChild(b);
  } else show();
})();

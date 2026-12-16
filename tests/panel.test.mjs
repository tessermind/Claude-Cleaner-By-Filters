import { JSDOM } from 'jsdom';
import 'fake-indexeddb/auto';
import fs from 'fs';

const code = fs.readFileSync(new URL('../extension/i18n.js', import.meta.url), 'utf8') + '\n' + fs.readFileSync(process.argv[2], 'utf8');
const LANG = process.env.CC_LANG || 'ru';
const dom = new JSDOM('<!DOCTYPE html><body></body>', { url: 'https://claude.ai/recents', runScripts: 'outside-only' });
const w = dom.window;
w.indexedDB = indexedDB;
w.structuredClone = structuredClone;
w.URL.createObjectURL = () => 'blob:x'; w.URL.revokeObjectURL = () => {};
w.localStorage.setItem('claudeCleaner.lang', LANG);
w.confirm = () => true; w.prompt = () => 'Мой пресет';

const day = 864e5, now = Date.now();
const iso = (d) => new Date(now - d * day).toISOString();
const mk = (uuid, name, msgs, extra = {}) => ({
  conv: { uuid, name, created_at: iso(extra.age || 1), updated_at: iso(extra.age || 1), model: extra.model || 'claude-opus-5-5', is_starred: !!extra.star, project: extra.project || null, settings: {}, summary: '' },
  full: { chat_messages: msgs.map((m, i) => ({ uuid: uuid + i, index: i, sender: i % 2 ? 'assistant' : 'human', created_at: iso(extra.age || 1), parent_message_uuid: i ? uuid + (i - 1) : null, attachments: [], files: [], content: [{ type: 'text', text: m }, ...(m.tool ? [{ type: 'tool_use', name: m.tool }] : [])] })) },
});
const chats = [
  mk('a', 'Перевод слова', ['переведи слово apple', 'яблоко']),
  mk('b', 'Важный проект', ['q1', 'a1', 'q2', 'a2', 'q3', 'a3 ```js\nx\n```', 'q4', 'a4'], {}),
  mk('c', 'Избранный короткий', ['hi', 'hello'], { star: true }),
  mk('d', 'Старый короткий', ['what does foo mean', 'bar'], { age: 200, model: 'claude-sonnet-5-5' }),
  mk('e', 'В проекте', ['x', 'y'], { project: { uuid: 'p1', name: 'Мой проект' } }),
  mk('f', '', ['пусто']),
  mk('g', 'Дубль старый', ['How to boil an egg?', 'ok'], { age: 10 }),
  mk('h', 'Дубль новый', ['how to boil an egg', 'ok'], { age: 2 }),
];
const deleted = [];
w.fetch = async (url, opts = {}) => {
  const u = String(url);
  const json = (b) => ({ ok: true, status: 200, text: async () => JSON.stringify(b) });
  if (opts.method === 'DELETE') { await sleep(30 + (w.__delCalls = (w.__delCalls || 0) + 1) * 80); const id = u.split('/').pop(); deleted.push(id); chats.splice(chats.findIndex((c) => c.conv.uuid === id), 1); return { ok: true, status: 204, text: async () => '' }; }
  if (u === '/api/organizations') return json([{ uuid: 'org', capabilities: ['chat'] }]);
  if (u.includes('/projects')) return json([{ uuid: 'p1', name: 'Мой проект' }]);
  if (u.includes('chat_conversations?')) return json(u.includes('offset=0') ? chats.map((c) => c.conv) : []);
  const id = u.split('chat_conversations/')[1].split('?')[0];
  return json(chats.find((c) => c.conv.uuid === id).full);
};
w.localStorage.setItem('claudeCleaner.filters.v2', JSON.stringify({ project: { on: true, sel: ['(без проекта)'] }, lang: { on: false, sel: ['ru', 'другой'] } }));
w.eval(code);
console.log('MIGRATED:', w.localStorage.getItem('claudeCleaner.filters.v2').match(/"sel":\[[^\]]*\]/g).join(' '));
const $ = (s) => w.document.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const titles = () => [...w.document.querySelectorAll('#cc-list tbody tr')].map((tr) => (tr.querySelector('input[data-u]').checked ? '[x] ' : '[ ] ') + tr.querySelector('a').textContent);
const fire = (el, t = 'input') => el.dispatchEvent(new w.Event(t, { bubbles: true }));

const answer = async (value) => { await sleep(20); const d = w.document.querySelector('#cc-dialog'); if (!d) return console.log('  (нет диалога)'); const i = d.querySelector('input'); if (i && value != null) i.value = value; d.querySelector('button[type=submit]').click(); await sleep(20); };
console.log('BEFORE SCAN: button', $('#cc-scan').className, '|', $('#cc-scan').textContent, '| empty:', $('#cc-list .cc-empty h2')?.textContent);
$('#cc-scan').click(); await sleep(500);
console.log('AFTER SCAN: button', JSON.stringify($('#cc-scan').className), '|', $('#cc-scan').textContent, '| stats:', $('#cc-stats').textContent, '| del:', $('#cc-del').textContent);
console.log('STATUS:', $('#cc-status').textContent);
console.log('default:', titles());
console.log('ACTIVEBAR default:', $('#cc-activebar').hidden, '|', $('#cc-active-n').textContent, '| reset in side:', !!$('#cc-side #cc-reset'));

const sel = $('#cc-preset');
for (const o of [...sel.options].filter((o) => o.value.startsWith('b:'))) { sel.value = o.value; fire(sel, 'change'); console.log('PRESET', o.textContent, '=>', titles()); }

// сброс + только «старше 100 дней»
$('#cc-reset').click();
let cb = $('#cc-filters input[data-f="idle"][data-p="on"]'); cb.checked = true; fire(cb);
let mn = $('#cc-filters input[data-f="idle"][data-p="min"]'); mn.value = '100'; fire(mn);
console.log('idle>=100:', titles());

// модель sonnet через чип
$('#cc-reset').click();
cb = $('#cc-filters input[data-f="model"][data-p="on"]'); cb.checked = true; fire(cb);
const chip = $('#cc-filters input[data-f="model"][data-v="claude-sonnet-5-5"]'); chip.checked = true; fire(chip);
console.log('model sonnet:', titles());

// код: есть
$('#cc-reset').click();
cb = $('#cc-filters input[data-f="code"][data-p="on"]'); cb.checked = true; fire(cb);
const r = $('#cc-filters input[data-f="code"][value="with"]'); r.checked = true; fire(r);
console.log('with code:', titles());

// регулярка
$('#cc-reset').click();
cb = $('#cc-filters input[data-f="inc"][data-p="on"]'); cb.checked = true; fire(cb);
const rx = $('#cc-filters input[data-f="inc"][data-p="regex"]'); rx.checked = true; fire(rx);
const ta = $('#cc-filters textarea[data-f="inc"]'); ta.value = '^what\\W'; fire(ta);
console.log('regex ^what\\W:', titles());

// без фильтров + все видимые + ручное снятие + удаление
$('#cc-reset').click();
console.log('no filters:', titles(), $('#cc-status').textContent);
console.log('ACTIVEBAR after reset hidden:', $('#cc-activebar').hidden);
const only = $('#cc-only'); only.checked = false; fire(only, 'change');
console.log('show all, nothing auto-selected:', titles());
for (const u of ['a','f']) { const x = $(`#cc-list input[data-u="${u}"]`); x.checked = true; fire(x, 'change'); }
const st = $('#cc-list input[data-u="c"]'); console.log('starred checkbox disabled:', st.disabled);
console.log('button:', $('#cc-del').textContent);
$('#cc-save-preset').click(); await answer('Мой пресет');
console.log('presets:', [...sel.options].map((o) => o.textContent));
console.log('BACKUP checkbox default:', $('#cc-backup').checked);
let downloads = 0; const origClick = w.HTMLAnchorElement.prototype.click; w.HTMLAnchorElement.prototype.click = function () { if (this.download) downloads++; };
$('#cc-del').click(); await answer();
const labels = new Set(); for (let t = 0; t < 30; t++) { labels.add($('#cc-del').textContent); await sleep(10); }
await sleep(800);
console.log('DEL button labels during delete:', [...labels].join(' | '), '| downloads:', downloads);
console.log('AFTER DELETE STATUS:', $('#cc-status').textContent);
{
  const cb = $('#cc-backup'); cb.checked = false; cb.dispatchEvent(new w.Event('change', { bubbles: true }));
  const x = $('#cc-list input[data-u="g"]'); x.checked = true; x.dispatchEvent(new w.Event('change', { bubbles: true }));
  downloads = 0;
  $('#cc-del').click(); await sleep(30);
  console.log('NO-BACKUP dialog text:', w.document.querySelector('#cc-dialog p')?.textContent);
  await answer(); await sleep(500);
  console.log('NO-BACKUP downloads:', downloads, '| saved pref:', w.localStorage.getItem('claudeCleaner.backupBeforeDelete'), '| status:', $('#cc-status').textContent);
}
// ---- превью ----
{
  const eye = $('#cc-list .cc-eye[data-peek="b"]');
  eye.dispatchEvent(new w.MouseEvent('mouseover', { bubbles: true }));
  await sleep(400);
  const pk = w.document.querySelector('#cc-peek');
  console.log('PEEK hover:', !!pk, '| messages:', pk?.querySelectorAll('.m').length, '| human:', pk?.querySelectorAll('.m.h').length, '| code blocks:', pk?.querySelectorAll('pre').length, '| title:', pk?.querySelector('header b')?.textContent);
  eye.dispatchEvent(new w.MouseEvent('mouseout', { bubbles: true })); await sleep(400);
  console.log('PEEK after mouseout closed:', !w.document.querySelector('#cc-peek'));
  eye.click(); await sleep(300);
  eye.dispatchEvent(new w.MouseEvent('mouseout', { bubbles: true })); await sleep(400);
  console.log('PEEK pinned stays after mouseout:', !!w.document.querySelector('#cc-peek'));
  w.document.querySelector('#cc-root').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  console.log('PEEK Esc closed:', !w.document.querySelector('#cc-peek'), '| panel still open:', !!w.document.querySelector('#cc-root').isConnected);
}
// ---- колонки ----
const heads = () => [...w.document.querySelectorAll('#cc-list th[data-i]')].map((t) => t.textContent.trim());
console.log('COLS default:', heads());
const ctx = (i) => w.document.querySelectorAll('#cc-list th[data-i]')[i].dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 100 }));
const pick = (label, nth = 0) => { const it = [...w.document.querySelectorAll('#cc-menu div[data-mi]')].filter((d) => d.textContent === label)[nth]; if (it) it.click(); else { console.log('  (нет пункта: ' + label + ')'); w.document.querySelector('#cc-menu')?.remove(); } };
ctx(1); pick('Повтор');                    // заменить «Исходящие» на «Повтор»
console.log('after replace:', heads());
ctx(1); pick('Модель', 0);                 // «Модель» уже показана — её не должно быть в списке
console.log('after replace with used col (should be unchanged):', heads());
ctx(2); pick('Переименовать…'); await answer('Мои');
console.log('after rename:', heads());
ctx(0); pick('Проект', 1);                  // добавить справа
console.log('after add right:', heads());
const rs = w.document.querySelectorAll('#cc-list th .rs')[0];
rs.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, clientX: 500 }));
w.document.dispatchEvent(new w.MouseEvent('mousemove', { clientX: 600 }));
w.document.dispatchEvent(new w.MouseEvent('mouseup', {}));
console.log('width name:', JSON.parse(w.localStorage.getItem('claudeCleaner.columns.v1'))[0].w);
$('#cc-cols').click(); pick('Вернуть колонки по умолчанию');
console.log('reset:', heads());
const drag = (type, i) => { const ev = new w.Event(type, { bubbles: true, cancelable: true }); ev.dataTransfer = { setData() {}, effectAllowed: '' }; w.document.querySelectorAll('#cc-list th[data-i]')[i].dispatchEvent(ev); };
drag('dragstart', 9); drag('dragover', 1); drag('drop', 1);
console.log('after drag Изменён -> pos 1:', heads());
console.log('DELETED:', deleted.sort(), 'STATUS:', $('#cc-status').textContent);

// ---- после обновления расширения: новая панель берёт таблицу из кэша без чтения чатов ----
const dom2 = new JSDOM('<!DOCTYPE html><body></body>', { url: 'https://claude.ai/recents', runScripts: 'outside-only' });
const w2 = dom2.window;
w2.indexedDB = indexedDB; w2.structuredClone = structuredClone; w2.localStorage.setItem('claudeCleaner.lang', LANG);
let fullReads = 0;
chats.push(mk('z', 'Совсем новый', ['новый вопрос', 'ответ']));
w2.fetch = async (url, opts) => { if (String(url).includes('chat_conversations/')) fullReads++; return w.fetch(url, opts); };
w2.eval(code);
await sleep(800);
const rows2 = [...w2.document.querySelectorAll('#cc-list tbody tr')].length;
console.log('RELOAD: full reads', fullReads, '| button', w2.document.querySelector('#cc-scan').textContent, '| stats', w2.document.querySelector('#cc-stats').textContent, '| table rows', rows2);

{
  const l = $('#cc-lang'); l.value = 'en'; l.dispatchEvent(new w.Event('change', { bubbles: true }));
  console.log('LANG en:', $('#cc-del').textContent, '|', $('#cc-reset').textContent, '|', $('#cc-preset').options[1]?.textContent, '|', $('#cc-stats').textContent, '|', $('#cc-list th[data-k]')?.textContent);
  const ru = [...w.document.querySelector('#cc-root').querySelectorAll('*')].map((e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('')).join(' ').match(/[А-Яа-яЁё]{3,}/g) || [];
  console.log('LANG en leftover Cyrillic (chat data excluded):', [...new Set(ru)].filter((x) => !/Перевод|Важный|Избранный|Старый|проект|Дубль|слова|короткий|новый|переведи|яблоко|пусто|Мой|старый|Совсем/.test(x)).join(', ') || 'none');
}
{
  const opened = []; w.open = (u) => opened.push(u);
  $('#cc-donate').click();
  const items = [...w.document.querySelectorAll('#cc-menu [data-mi]')].map((d) => d.textContent);
  w.document.querySelector('#cc-menu [data-mi="0"]').click();
  console.log('DONATE', $('#cc-donate').textContent, '| menu:', items.join(', '), '| opened:', opened.join(' '));
}
{
  // галочка числового фильтра без значения не должна выбирать все чаты
  $('#cc-reset')?.click();
  const on = w.document.querySelector('input[data-f=human][data-p=on]'); on.click(); await sleep(50);
  console.log('EMPTY RANGE selected:', $('#cc-del').textContent, '| disabled:', $('#cc-del').disabled);
  // звезда, поставленная после скана, защищает при удалении
  const victim = chats.find((c) => !c.conv.is_starred);
  const cb = $(`#cc-list input[data-u="${victim.conv.uuid}"]`) || null;
  if (!$('#cc-only').checked) {} else { $('#cc-only').click(); await sleep(50); }
  const box = $(`#cc-list input[data-u="${victim.conv.uuid}"]`); box.checked = true; box.dispatchEvent(new w.Event('change', { bubbles: true }));
  victim.conv.is_starred = true;
  const before = deleted.length;
  $('#cc-del').click(); await answer(); await sleep(600);
  console.log('STAR AFTER SCAN deleted now:', deleted.length - before, '| status:', $('#cc-status').textContent);
  // кнопка очистки сохранённых данных
  $('#cc-clear').click(); await answer(); await sleep(300);
  console.log('CLEAR rows:', w.document.querySelectorAll('#cc-list tbody tr').length, '| status:', $('#cc-status').textContent, '| empty:', $('#cc-list h2')?.textContent);
}
process.exit(0);

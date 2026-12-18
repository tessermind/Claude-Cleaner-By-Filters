// Сборка: locales/*.json → extension/i18n.js и extension/_locales/*/messages.json, проверка переводов,
// затем zip в dist/. Запуск: node tools/build.mjs [--zip]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..');
const LOC = path.join(ROOT, 'locales');
const EXT = path.join(ROOT, 'extension');
const NAME = 'Claude Cleaner with Filters';

const en = JSON.parse(fs.readFileSync(path.join(LOC, 'en.json'), 'utf8'));
const phs = (v) => new Set((typeof v === 'object' ? Object.values(v).join(' ') : v).match(/\{\w+\}/g) || []);
const tags = (v) => ((typeof v === 'object' ? Object.values(v).join(' ') : v).match(/<\/?b>/g) || []).length;

const dicts = {};
let errors = 0;
const fail = (m) => { errors++; console.error('  ✗', m); };
for (const f of fs.readdirSync(LOC).filter((f) => f.endsWith('.json')).sort()) {
  const code = f.slice(0, -5);
  const d = JSON.parse(fs.readFileSync(path.join(LOC, f), 'utf8'));
  for (const k of Object.keys(en)) {
    if (!(k in d)) { fail(`${code}: нет ключа ${k}`); continue; }
    if ((typeof en[k] === 'object') !== (typeof d[k] === 'object')) fail(`${code}: ${k} — другой тип (строка/плюрал)`);
    for (const p of phs(en[k])) if (!phs(d[k]).has(p)) fail(`${code}: ${k} — потерян ${p}`);
    if (tags(en[k]) && tags(en[k]) !== tags(d[k]) && typeof en[k] !== 'object') fail(`${code}: ${k} — теги <b> не совпадают`);
    if (typeof d[k] === 'object') {
      const need = new Intl.PluralRules(code.replace('_', '-')).resolvedOptions().pluralCategories;
      for (const c of need) if (!(c in d[k])) fail(`${code}: ${k} — нет формы ${c}`);
    }
  }
  for (const k of Object.keys(d)) if (!(k in en)) fail(`${code}: лишний ключ ${k}`);
  if ((d['ext.description'] || '').length > 132) fail(`${code}: ext.description длиннее 132 (${d['ext.description'].length})`);
  dicts[code] = d;
}
if (errors) { console.error(`Ошибок в переводах: ${errors}`); process.exit(1); }

// словари для панели (без ключей стора)
const ui = Object.fromEntries(Object.entries(dicts).map(([c, d]) => [c, Object.fromEntries(Object.entries(d).filter(([k]) => !k.startsWith('ext.')))]));
fs.writeFileSync(path.join(EXT, 'i18n.js'),
  '// Сгенерировано tools/build.mjs из locales/*.json. Не править руками.\nglobalThis.__ccI18n = ' + JSON.stringify(ui) + ';\n');

// _locales для манифеста и карточки в Chrome Web Store
fs.rmSync(path.join(EXT, '_locales'), { recursive: true, force: true });
for (const [code, d] of Object.entries(dicts)) {
  const dir = path.join(EXT, '_locales', code);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'messages.json'), JSON.stringify({
    extName: { message: NAME },
    extDescription: { message: d['ext.description'] },
    actionTitle: { message: d['ext.action'] },
  }, null, 2) + '\n');
}
console.log(`i18n: ${Object.keys(dicts).join(', ')} (${Object.keys(en).length} ключей)`);

// zip без внешних зависимостей
if (process.argv.includes('--zip')) {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
  const files = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); e.isDirectory() ? walk(p) : files.push(p); } };
  walk(EXT);
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const local = [], central = []; let off = 0;
  for (const f of files.sort()) {
    const name = Buffer.from(path.relative(EXT, f).split(path.sep).join('/'));
    const raw = fs.readFileSync(f), comp = zlib.deflateRawSync(raw), crc = crc32(raw);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(name.length, 26);
    local.push(h, name, comp);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(off, 42);
    central.push(c, name);
    off += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  fs.mkdirSync(path.join(ROOT, 'dist'), { recursive: true });
  for (const old of fs.readdirSync(path.join(ROOT, 'dist'))) if (old.endsWith('.zip')) fs.rmSync(path.join(ROOT, 'dist', old));
  const out = path.join(ROOT, 'dist', `claude-cleaner-with-filters-${manifest.version}.zip`);
  fs.writeFileSync(out, Buffer.concat([...local, cd, end]));
  console.log('zip:', out, files.length, 'файлов');
}

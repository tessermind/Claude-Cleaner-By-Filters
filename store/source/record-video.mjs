import puppeteer from 'puppeteer-core';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL = 'file:///B:/Temp/Claude/ClaudeCleaner/video/page/video.html?l=en';
const OUT = 'B:/Temp/Claude/ClaudeCleaner/video/raw.webm';

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true,
  userDataDir: 'B:/Temp/Claude/ClaudeCleaner/video/prof',
  args: ['--hide-scrollbars', '--allow-file-access-from-files'],
  defaultViewport: { width: 1280, height: 800 },
});
const page = await browser.newPage();
await page.goto(URL);
await new Promise((r) => setTimeout(r, 600));

// fake cursor and caption overlay
await page.evaluate(() => {
  const c = document.createElement('div');
  c.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M3 2l7 19 2.5-8L21 10z" fill="#fff" stroke="#000" stroke-width="1.4"/></svg>';
  Object.assign(c.style, { position: 'fixed', left: '640px', top: '420px', zIndex: 2147483647, pointerEvents: 'none', transform: 'translate(-3px,-2px)' });
  document.documentElement.appendChild(c);
  document.addEventListener('mousemove', (e) => { c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; }, true);
  const cap = document.createElement('div');
  Object.assign(cap.style, { position: 'fixed', left: '50%', bottom: '74px', transform: 'translateX(-50%)', zIndex: 2147483646,
    background: 'rgba(20,20,19,.92)', color: '#f5f4ef', font: '500 20px "Segoe UI",system-ui,sans-serif', padding: '10px 20px',
    borderRadius: '10px', border: '1px solid #3a3936', pointerEvents: 'none', opacity: '0', transition: 'opacity .25s' });
  cap.id = 'vcap'; document.documentElement.appendChild(cap);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let mx = 640, my = 420;
const moveTo = async (x, y, steps = 25) => { await page.mouse.move(x, y, { steps }); mx = x; my = y; };
const center = async (sel) => {
  const el = await page.waitForSelector(sel, { timeout: 5000 });
  await el.scrollIntoView();
  const b = await el.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2];
};
const click = async (sel) => { const [x, y] = await center(sel); await moveTo(x, y); await sleep(250); await page.mouse.click(x, y); };
const caption = (t) => page.evaluate((t) => { const c = document.getElementById('vcap'); c.textContent = t; c.style.opacity = t ? '1' : '0'; }, t);

const rec = await page.screencast({ path: OUT, fps: 30 });
await page.mouse.move(mx, my);
await sleep(800);

await caption('Open the panel on claude.ai and scan your chats once');
await sleep(1200);
await click('#cc-list [data-act=scan]');
await sleep(3800);

await caption('Pick a preset: here, one-off questions');
await sleep(600);
await click('#cc-preset');
await page.evaluate(() => { const s = document.querySelector('#cc-preset'); s.value = 'b:oneShot'; s.dispatchEvent(new Event('change')); });
await sleep(2600);

await caption('Change any filter and the list updates right away');
await click('input[data-f=human][data-p=max]');
await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control');
await sleep(300);
await page.keyboard.type('3', { delay: 120 });
await page.evaluate(() => { const i = document.querySelector('input[data-f=human][data-p=max]'); i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); });
await sleep(2200);

await caption('Hover the eye icon to read a chat without opening it');
const [ex, ey] = await center('.cc-eye[data-peek=c0]');
await page.evaluate(() => { const e = document.querySelector('.cc-eye[data-peek=c0]'); e.style.opacity = 1; });
await moveTo(ex, ey);
await sleep(3000);
await moveTo(ex + 380, ey + 140, 20);
await sleep(500);

await caption('Untick anything you want to keep');
const boxes = await page.$$('#cc-list tbody input[type=checkbox]');
for (const i of [2, 5]) { const b = await boxes[i].boundingBox(); await moveTo(b.x + b.width / 2, b.y + b.height / 2, 15); await sleep(200); await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); await sleep(500); }
await sleep(1000);

await caption('Delete asks for confirmation and downloads a JSON backup first');
await click('#cc-del');
await sleep(1200);
const cancel = await page.$('[data-act=cancel]');
await sleep(3200);
await caption('');
await sleep(700);

await rec.stop();
await browser.close();
console.log('done');

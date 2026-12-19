// Browser test of the desktop app on the local server. Uses the pre-installed Playwright.
//   node test/e2e-browser.mjs <artifacts-folder-copy> [screenshot-dir]
// Run it against a COPY of your folder: it ticks items and adds a test artifact.
import { createRequire } from 'node:module';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { createFolder } from '../folder.mjs';
import { startServer } from '../server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const [FOLDER, SHOTS] = process.argv.slice(2);
if (!FOLDER) throw new Error('Usage: node test/e2e-browser.mjs <artifacts-folder-copy> [screenshot-dir]');

const results = [];
const ok = (name, pass, extra = '') => results.push(`${pass ? 'PASS' : 'FAIL'}  ${name}${extra ? `  (${extra})` : ''}`);
const dataOf = async id => JSON.parse(await readFile(`${FOLDER}/artifacts/${id}/data.json`, 'utf8').catch(() => 'null'));
async function until(fn, ms = 4000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 100))) {
    if (await fn()) return true;
  }
  return false;
}

const server = await startServer({ root: FOLDER, port: 0 });
const APP = `http://localhost:${server.address().port}/`;
const browser = await chromium.launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 1100, height: 760 } })).newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => m.type() === 'error' && errors.push(m.text()));

  await page.goto(APP);
  await page.waitForSelector('.tile');
  ok('opens straight to tiles, no setup', await page.isHidden('#setup'));
  ok('settings button hidden', await page.isHidden('#settings'));
  ok('no service worker locally', (await page.evaluate(() => navigator.serviceWorker.getRegistrations())).length === 0);

  await page.click('text=Cat checklist');
  const cat = page.frameLocator('#viewer iframe');
  const box = n => cat.locator('input[type=checkbox]').nth(n);
  await cat.locator('li').first().waitFor();
  await box(1).check();
  ok('tick is written to data.json', await until(async () => (await dataOf('cat-checklist'))?.value?.done?.daily?.Dinner === true));
  const rec = await dataOf('cat-checklist');
  ok('data.json records device and time', !!rec.device && rec.updatedAt > 0, `device ${rec.device}`);

  // Syncthing brings the phone's copy, with Breakfast ticked.
  const phone = structuredClone(rec);
  phone.value.done.daily.Breakfast = true;
  Object.assign(phone, { updatedAt: Date.now() + 5, device: 'phone' });
  await writeFile(`${FOLDER}/artifacts/cat-checklist/data.json`, JSON.stringify(phone));
  ok('change from another device shows live', await until(() => box(0).isChecked()));

  // The desktop then ticks one more, on top of the phone's copy: no conflict file.
  await box(2).check();
  await until(async () => (await dataOf('cat-checklist')).value.done.daily['Fresh water']);
  const daily = (await dataOf('cat-checklist')).value.done.daily;
  ok('desktop write keeps the phone\'s ticks', daily.Breakfast && daily.Dinner && daily['Fresh water']);
  ok('no conflict file for in-order writes',
    !(await readdir(`${FOLDER}/artifacts/cat-checklist`)).some(n => n.includes('conflict')));

  await page.reload();
  await cat.locator('li').first().waitFor();
  ok('ticks persist across reload', await box(2).isChecked());

  // Claude saves a new artifact (the MCP server uses the same folder logic).
  await page.click('#back');
  await page.waitForSelector('#home:not([hidden])');
  const tiles = (await page.$$('.tile')).length;
  await createFolder(FOLDER).save({
    id: 'e2e-counter', title: 'Test counter', icon: '🧪',
    html: '<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"></head><body>' +
      '<button id="b">+1</button> <span id="n">0</span><script>let s;' +
      'store.get().then(v=>{s=v;n.textContent=s.count||0});' +
      'b.onclick=()=>{s.count=(s.count||0)+1;n.textContent=s.count;store.set(s)}</script></body></html>',
  });
  ok('new artifact appears on the open home screen', await until(async () => (await page.$$('.tile')).length === tiles + 1));
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/local-home.png` });
  await page.click('text=Test counter');
  const counter = page.frameLocator('#viewer iframe');
  await counter.locator('#b').click();
  await counter.locator('#b').click();
  ok('new artifact saves state', await until(async () => (await dataOf('e2e-counter'))?.value?.count === 2));

  ok('no page errors', errors.length === 0, errors.join('; '));
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
  console.log(results.join('\n'));
  if (results.some(r => r.startsWith('FAIL'))) process.exitCode = 1;
}

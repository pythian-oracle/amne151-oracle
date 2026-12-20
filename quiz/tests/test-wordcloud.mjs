/**
 * Seed ~20 cloud words on a live room, screenshot packed cloud, wipe.
 */
import { setTimeout as sleep } from 'timers/promises';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { loadPlaywright, startServer, loginHostPage, openRoom, api } from './helpers.mjs';

/** Merged button: press once to reveal (if needed), again to advance. */
async function advance(page, wait = 450) {
  const t = (await page.textContent('#nextBtn')) || '';
  if (/Reveal/i.test(t)) { await page.click('#nextBtn'); await new Promise(r => setTimeout(r, wait)); }
  await page.waitForFunction(() => /Next question|Final leaderboard/i.test(document.getElementById('nextBtn').textContent || ''), { timeout: 8000 });
  await page.click('#nextBtn');
  await new Promise(r => setTimeout(r, wait));
}


const __dirname = path.dirname(fileURLToPath(import.meta.url));
const shotsDir = '/tmp/amne151-quiz-shots';
fs.mkdirSync(shotsDir, { recursive: true });

const playwright = await loadPlaywright();
const PORT = 8771;
const app = await startServer(PORT);
const BASE = app.base + '/quiz';

const SAMPLE = [
  ['wrath', 'anger'], ['pride'], ['honour', 'glory'], ['rage'], ['wrath'],
  ['brave'], ['grief'], ['wrath', 'pride'], ['honour'], ['fury'],
  ['glory', 'rage'], ['anger', 'pride'], ['wrath'], ['sulking'], ['timē'],
  ['honour', 'wrath'], ['rage', 'fury'], ['pride'], ['glory'], ['anger'],
];

const browser = await playwright.chromium.launch({ headless: true });
let code = 0;
try {
  const host = await browser.newPage();
  host.on('dialog', async (d) => d.accept());
  await loginHostPage(host, app.base);
  await openRoom(host, { section: '1', week: '9', quiz: 'lecture-review-1' });
  for (let i = 0; i < 40; i++) {
    await sleep(200);
    if (!(await host.evaluate(() => document.getElementById('live').classList.contains('hidden')))) break;
  }
  const room = (await host.textContent('#roomCodeDisplay')).trim();
  console.log('ROOM', room);

  // Advance to cloud: through the Hard Mode gate, then remaining questions
  for (let i = 0; i < 12; i++) {
    const onGate = await host.evaluate(() => {
      const box = document.getElementById('hmGateBox');
      return box && !box.classList.contains('hidden');
    });
    if (onGate) break;
    await advance(host);
    await sleep(350);
  }
  await host.waitForSelector('#hmGateBox:visible', { timeout: 8000 });
  await host.click('#hmGateChooseMc');
  await sleep(450);
  for (let i = 0; i < 8; i++) {
    const promptNow = await host.textContent('#prompt');
    if (/In your view/i.test(promptNow || '')) break;
    await advance(host);
    await sleep(350);
  }
  const prompt = await host.textContent('#prompt');
  console.log('PROMPT', prompt.slice(0, 60));
  if (!/In your view/i.test(prompt)) throw new Error('not on cloud Q: ' + prompt);

  // Seed answers via Firebase from page
  const seeded = [];
  for (let i = 0; i < SAMPLE.length; i++) {
    const join = await api(app.base, '/api/rooms/' + room + '/join', {
      method: 'POST',
      body: { name: 'Cloud Student ' + (i + 1) },
    });
    const words = {};
    SAMPLE[i].forEach((w, j) => { words[j] = { raw: w }; });
    const ans = await api(app.base, '/api/rooms/' + room + '/answer', {
      method: 'POST',
      body: { playerToken: join.data.playerToken, payload: { kind: 'cloud', words } },
    });
    seeded.push(ans.status === 200 ? 'OK' : (ans.data.error || ans.status));
  }
  console.log('SEED', seeded.filter((x) => x === 'OK').length + '/' + seeded.length);

  const xssJoin = await api(app.base, '/api/rooms/' + room + '/join', {
    method: 'POST',
    body: { name: 'Cloud Markup Student' },
  });
  const xssAns = await api(app.base, '/api/rooms/' + room + '/answer', {
    method: 'POST',
    headers: { 'x-player-token': xssJoin.data.playerToken },
    body: { playerToken: xssJoin.data.playerToken, payload: { kind: 'cloud', words: { 0: { raw: '<img src=x onerror=alert(1)>' } } } },
  });
  if (xssAns.status !== 200) throw new Error('xss cloud answer failed: ' + JSON.stringify(xssAns.data));

  await sleep(2500);
  const info = await host.evaluate(() => {
    const stage = document.querySelector('#cloud .wc-stage');
    const words = [...document.querySelectorAll('#cloud .wc-word')];
    const sizes = words.map((w) => parseFloat(getComputedStyle(w).fontSize));
    const rots = words.map((w) => w.style.transform || '');
    const wrath = words.find((w) => /wrath/i.test(w.textContent));
    const rare = words.find((w) => /sulking|brave|timē|grief/i.test(w.textContent));
    return {
      hasStage: !!stage,
      wordCount: words.length,
      meta: (document.querySelector('#cloud .wc-meta') || {}).textContent || '',
      topHasClass: !!document.querySelector('#cloud .wc-word.wc-top'),
      allHorizontal: rots.every((t) => !t || t === 'none' || t === 'rotate(0deg)'),
      maxFs: Math.max(...sizes, 0),
      minFs: Math.min(...sizes.filter(Boolean), 999),
      wrathFs: wrath ? parseFloat(getComputedStyle(wrath).fontSize) : 0,
      rareFs: rare ? parseFloat(getComputedStyle(rare).fontSize) : 0,
      injected: !!document.querySelector('#cloud img, #cloud script'),
      markupText: [...document.querySelectorAll('#cloud .wc-word')].some((w) => w.textContent.indexOf('<img') !== -1)
    };
  });
  console.log('CLOUD', JSON.stringify(info));
  if (!info.hasStage || info.wordCount < 8) throw new Error('word cloud not rendered well: ' + JSON.stringify(info));
  if (!info.allHorizontal) throw new Error('words must be horizontal (no rotation)');
  if (!(info.wrathFs > info.rareFs * 1.3)) throw new Error('frequency sizing not noticeable: ' + JSON.stringify(info));
  if (!(info.maxFs >= info.minFs * 1.5)) throw new Error('size range too flat: ' + JSON.stringify(info));
  if (info.injected) throw new Error('word cloud rendered student markup as HTML');
  if (!info.markupText) throw new Error('escaped cloud word missing from text: ' + JSON.stringify(info));

  await host.screenshot({ path: path.join(shotsDir, 'host-wordcloud.png'), fullPage: true });
  console.log('SHOT host-wordcloud.png');

  // Review all (while still in live view): cloud should be plain text list, not graphic
  await host.click('#reviewBtn');
  await sleep(800);
  const reviewCloud = await host.evaluate(() => {
    const items = [...document.querySelectorAll('#reviewList .review-item')];
    const cloudItem = items.find((el) => /In your view/i.test(el.textContent || ''))
      || items.find((el) => el.querySelector('.rq-cloud-list'));
    if (!cloudItem) return { ok: false, reason: 'no cloud review item' };
    const list = cloudItem.querySelector('.rq-cloud-list');
    const graphic = cloudItem.querySelector('.wc-stage, .wc-word, [data-review-cloud]');
    return {
      ok: !!list && !graphic,
      text: (list && list.textContent) || '',
      hasGraphic: !!graphic
    };
  });
  console.log('REVIEW_CLOUD', JSON.stringify(reviewCloud));
  if (!reviewCloud.ok) throw new Error('review cloud should be text list: ' + JSON.stringify(reviewCloud));
  if (!/wrath\s*×\s*\d+/i.test(reviewCloud.text)) throw new Error('expected wrath ×N in list: ' + reviewCloud.text);
  await host.screenshot({ path: path.join(shotsDir, 'host-review.png'), fullPage: true });
  console.log('SHOT host-review.png');

  await host.click('#closeReviewBtn');
  await sleep(400);

  // Start new word cloud: clears screen; round-1 answers appear, old ones don't
  if (!(await host.isVisible('#newCloudBtn'))) throw new Error('newCloudBtn not visible on cloud Q');
  await host.click('#newCloudBtn');
  await sleep(1500);
  const cleared = await host.evaluate(() => ({
    words: document.querySelectorAll('#cloud .wc-word').length,
    resp: document.getElementById('respCount').textContent.trim()
  }));
  console.log('CLEARED', JSON.stringify(cleared));
  if (cleared.words !== 0 || cleared.resp !== '0') throw new Error('cloud not cleared: ' + JSON.stringify(cleared));
  const r1join = await api(app.base, '/api/rooms/' + room + '/join', {
    method: 'POST',
    body: { name: 'Cloud Round Two' },
  });
  const r1ans = await api(app.base, '/api/rooms/' + room + '/answer', {
    method: 'POST',
    body: { playerToken: r1join.data.playerToken, payload: { kind: 'cloud', words: { 0: { raw: 'kleos' } } } },
  });
  const r1 = r1ans.status === 200 ? 'OK' : (r1ans.data.error || r1ans.status);
  await sleep(1500);
  const after = await host.evaluate(() => [...document.querySelectorAll('#cloud .wc-word')].map((w) => w.textContent.trim()));
  console.log('ROUND1', r1, JSON.stringify(after));
  if (after.length !== 1 || !/kleos/i.test(after[0])) throw new Error('round 1 cloud wrong: ' + JSON.stringify(after));
  if (!/Next question|Final/i.test(await host.textContent('#nextBtn')) && !/Reveal/i.test(await host.textContent('#nextBtn'))) throw new Error('nextBtn label odd');
  await host.screenshot({ path: path.join(shotsDir, 'host-newcloud.png'), fullPage: true });
  await host.click('#endBtn', { force: true });
  await sleep(1000);
  console.log('WORDCLOUD_TEST_PASS');
} catch (e) {
  code = 1;
  console.error('WORDCLOUD_TEST_FAIL', e.stack || e);
} finally {
  await browser.close();
  await app.stop();
}
process.exit(code);

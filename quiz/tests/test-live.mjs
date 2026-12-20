/**
 * Live smoke: host + 3 phones against the Term 2 server.
 * Order: Paris mc, Ixion, Chiron, Schliemann, Judgement, gate, Earth-born, Atreus, Troy, Argives, cloud.
 * Covers reveal stats, Review all (n/m correct), phone review mirror, podium, end session.
 */
import { setTimeout as sleep } from 'timers/promises';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { loadPlaywright, startServer, loginHostPage, openRoom } from './helpers.mjs';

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
const PORT = 8766;
const app = await startServer(PORT);
const BASE = app.base + '/quiz';

const browser = await playwright.chromium.launch({ headless: true });
function L(m) { console.log(m); }
function fail(msg) { throw new Error(msg); }
let exitCode = 0;

async function waitVisible(page, sel, ms = 12000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const ok = await page.evaluate((s) => {
      const el = document.querySelector(s);
      if (!el || el.classList.contains('hidden')) return false;
      const st = getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden';
    }, sel).catch(() => false);
    if (ok) return;
    await sleep(200);
  }
  fail('timeout waiting for ' + sel);
}

try {
  const host = await browser.newPage();
  host.setDefaultTimeout(20000);
  host.on('dialog', async (d) => { L('HOST_DIALOG: ' + d.message()); await d.accept(); });

  await loginHostPage(host, app.base);
  if (await host.$eval('#startRoomBtn', (el) => el.disabled)) fail('Open room disabled');
  await openRoom(host, { section: '1', week: '9', quiz: 'lecture-review-1' });
  await waitVisible(host, '#live');
  const room = (await host.textContent('#roomCodeDisplay')).trim();
  L('ROOM: ' + room);

  async function joinPlayer(name, nick) {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const page = await ctx.newPage();
    page.on('dialog', async (d) => { L(name + '_DIALOG: ' + d.message()); await d.accept(); });
    await page.goto(BASE + '/play.html?room=' + room, { waitUntil: 'networkidle' });
    await page.fill('#nickInput', nick);
    await page.click('#joinBtn');
    await sleep(1600);
    const joined = await page.evaluate(() => document.getElementById('joinPanel').classList.contains('hidden'));
    L(name + '_JOINED: ' + joined);
    if (!joined) fail(name + ' join failed');
    return { ctx, page, name, nick };
  }

  const p1 = await joinPlayer('P1', 'Achilles Pelides');
  const p2 = await joinPlayer('P2', 'Hector of Troy');
  const p3 = await joinPlayer('P3', 'Patroclus of Opus');

  async function answerMc(p, indices) {
    await sleep(400);
    await waitVisible(p.page, '#mcBox');
    for (const ix of indices) await p.page.click(`.tap-option[data-index="${ix}"]`);
    await p.page.click('#submitBtn');
    await sleep(700);
    L(p.name + '_MC: ' + (await p.page.textContent('#status')));
  }
  async function answerShort(p, text) {
    await sleep(400);
    await waitVisible(p.page, '#answerPanel');
    await p.page.fill('#answer', text);
    await p.page.click('#submitBtn');
    await sleep(700);
    L(p.name + '_SHORT: ' + (await p.page.textContent('#status')));
  }
  async function answerOpen(p, text) {
    await sleep(400);
    await waitVisible(p.page, '#answerPanel');
    await p.page.fill('#answerLong', text);
    await p.page.click('#submitBtn');
    await sleep(700);
  }
  async function answerCloud(p, words) {
    await sleep(400);
    await waitVisible(p.page, '#cloudBox');
    const inputs = p.page.locator('#cloudBox input');
    for (let i = 0; i < words.length; i++) await inputs.nth(i).fill(words[i]);
    await p.page.click('#submitBtn');
    await sleep(700);
  }
  async function hostNext() { await advance(host, 700); }

  // Q0 mc single
  L('Q0: ' + (await host.textContent('#prompt')).slice(0, 60));
  await answerMc(p1, [2]);
  await sleep(1200);
  await answerMc(p2, [1]);
  await answerMc(p3, [2]);
  await host.click('#nextBtn'); // reveal
  await sleep(800);
  const reveal0 = await host.textContent('#revealBox');
  L('REVEAL0: ' + (reveal0 || '').replace(/\s+/g, ' ').slice(0, 120));
  if (!/\d+\/\d+ correct/i.test(reveal0 || '')) fail('reveal missing n/m correct stats');

  await hostNext(); // Q1 Ixion short
  await answerShort(p1, 'Ixion');
  await sleep(2000);
  await answerShort(p2, 'it was Ixion');
  await answerShort(p3, 'Sisyphus');

  await hostNext(); // Q2 Chiron
  await hostNext(); // Q3 ivory shoulder
  await hostNext(); // Q4 Schliemann open
  await waitVisible(p1.page, '#answerLong');
  // No sample text in open box; single prompt + one hint
  const openPh = await p1.page.getAttribute('#answerLong', 'placeholder');
  if (openPh) fail('open answerLong should have no placeholder, got: ' + openPh);
  await p1.page.screenshot({ path: path.join(shotsDir, 'clean-open.png'), fullPage: true });
  L('SHOT: clean-open.png');
  await hostNext(); // Q5 Judgement open
  await hostNext(); // Hard Mode gate
  await host.waitForSelector('#hmGateBox:visible', { timeout: 8000 });
  await host.click('#hmGateChooseMc'); // (a) keep normal MC
  await sleep(700);
  // Earth-born multi-MC (post-gate, easy mode)
  await answerMc(p1, [0, 2, 4]); // exact
  await answerMc(p2, [0]); // partial Cecrops only
  await answerMc(p3, [1]); // Theseus — wrong
  await hostNext(); // Atreus
  await answerMc(p1, [0, 1, 3, 5, 6]);
  await answerMc(p2, [0]);
  await answerMc(p3, [0, 1, 3, 5, 6]);
  await hostNext(); // Troy
  await answerMc(p1, [0, 1, 3, 5, 6]);
  await answerMc(p2, [0, 1]);
  await answerMc(p3, [2, 4]); // wrong
  await hostNext(); // Argives vs Troy
  await answerMc(p1, [0, 2, 4, 6, 8, 10, 11, 12]);
  await answerMc(p2, [0, 1]); // partial / mixed
  await answerMc(p3, [1, 3, 5]); // Trojans only — wrong

  // next → cloud
  await hostNext();
  L('CLOUD: ' + (await host.textContent('#prompt')).slice(0, 60));
  await answerCloud(p1, ['wrath', 'pride']);
  await answerCloud(p2, ['anger']);
  await answerCloud(p3, ['rage']);

  await host.click('#nextBtn'); // reveal
  await sleep(1000);
  await host.click('#boardBtn');
  await sleep(500);

  // Review all
  await host.click('#reviewBtn');
  await sleep(800);
  await waitVisible(host, '#reviewPanel');
  const review = await host.textContent('#reviewList');
  L('REVIEW_SNIP: ' + (review || '').replace(/\s+/g, ' ').slice(0, 220));
  if (!/correct \(\d+%\)|response/i.test(review || '')) fail('review missing room stats');
  if (!/Aphrodite|Argives|Danaans|Ixion|Achilles|Cecrops|Erechtheus/i.test(review || '')) fail('review missing questions');
  // No student nicknames in review
  if (/\bAchilles Pelides\b/.test(review || '') && /rank|pts/i.test(review || '')) {
    fail('review should not show player scores/names as board');
  }
  // Stats like 2/3 correct should appear for Q0
  if (!/\d+\/\d+ correct/i.test(review || '')) fail('review missing n/m correct');
  if (!/\d+ responses?/i.test(review || '')) fail('review missing cloud/open response counts');
  if (!/wrath|anger|rage|pride/i.test(review || '')) fail('review missing cloud words as text');
  if (/data-review-cloud|wc-stage/i.test(await host.content())) {
    const hasGraphic = await host.evaluate(() => !!document.querySelector('#reviewList .wc-stage, #reviewList [data-review-cloud]'));
    if (hasGraphic) fail('review must not show graphic word cloud');
  }

  await host.screenshot({ path: path.join(shotsDir, 'host-review.png'), fullPage: true });
  L('SHOT: host-review.png');

  // Phones should mirror host answer review via meta.review
  for (const p of [p1, p2, p3]) {
    await waitVisible(p.page, '#reviewPanel', 12000);
    const phoneReview = await p.page.textContent('#reviewList');
    L(p.name + '_REVIEW_SNIP: ' + (phoneReview || '').replace(/\s+/g, ' ').slice(0, 180));
    if (!/Aphrodite|Argives|Danaans|Ixion|Cecrops|Erechtheus/i.test(phoneReview || '')) {
      fail(p.name + ' phone review missing questions');
    }
    if (!/Your answer:/i.test(phoneReview || '')) {
      fail(p.name + ' phone review missing own answer lines');
    }
    if (!/wrath|anger|rage|pride/i.test(phoneReview || '')) {
      fail(p.name + ' phone review missing cloud words (or see-the-screen fallback)');
    }
    // Gate must not appear as a review item
    if (/Multiple Choice|Freeform Entry|Hard Mode\?/i.test(phoneReview || '')) {
      fail(p.name + ' phone review should skip hardModeGate');
    }
  }
  await p1.page.screenshot({ path: path.join(shotsDir, 'phone-review.png'), fullPage: true });
  L('SHOT: phone-review.png');

  // Scores on phones (visible on review panel too)
  for (const p of [p1, p2, p3]) {
    const s = await p.page.evaluate(() => {
      for (const id of ['reviewScore', 'myScore', 'waitScore', 'endScore']) {
        const el = document.getElementById(id);
        if (el && !el.closest('.hidden') && el.offsetParent !== null) return el.textContent.trim();
        if (el && id === 'reviewScore') {
          const panel = document.getElementById('reviewPanel');
          if (panel && !panel.classList.contains('hidden')) return el.textContent.trim();
        }
      }
      return '';
    });
    L(p.name + '_SCORE: ' + s);
    if (!/Score\s+\d+/i.test(s)) fail(p.name + ' missing score');
  }

  // Closing host review should hide phone review
  await host.click('#closeReviewBtn');
  await sleep(1200);
  for (const p of [p1, p2, p3]) {
    const still = await p.page.evaluate(() => {
      const el = document.getElementById('reviewPanel');
      return el && !el.classList.contains('hidden');
    });
    if (still) fail(p.name + ' still showing review after host closed it');
  }
  L('PHONE_REVIEW_CLEARED: ok');

  await host.click('#endBtn');
  await sleep(2200);
  const ended = await fetch(app.base + '/api/rooms/' + room).then((r) => r.json());
  L('AFTER_END: ' + JSON.stringify(ended));
  if (!ended.ended) fail('room not ended');
  const unlocks = await fetch(app.base + '/api/self-study').then((r) => r.json());
  if (!(unlocks.unlocks || []).some((u) => u.week_number === 9 && u.quiz_id === 'lecture-review-1')) {
    fail('self-study not unlocked after live session');
  }

  await p1.ctx.close(); await p2.ctx.close(); await p3.ctx.close();
  L('LIVE_SMOKE_PASS');
} catch (e) {
  exitCode = 1;
  L('LIVE_SMOKE_FAIL: ' + (e && e.stack ? e.stack : e));
} finally {
  await browser.close().catch(() => {});
  await app.stop();
}
process.exit(exitCode);

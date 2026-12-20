/**
 * Self-quiz E2E — final order:
 * Paris mc, Ixion, Chiron, Schliemann open, Judgement open,
 * Hard Mode gate, Earth-born multi-MC, Atreus/Troy/Argives multi, cloud.
 */
import assert from 'assert';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { loadPlaywright, startServer, api, hostLogin, hostHeaders } from './helpers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..', '..');
const shotsDir = '/tmp/amne151-quiz-shots';
fs.mkdirSync(shotsDir, { recursive: true });

const playwright = await loadPlaywright();

async function checkAndNext(page) {
  if (await page.isVisible('#checkBtn')) {
    await page.click('#checkBtn');
    await page.waitForSelector('#feedback:not(.hidden)');
  }
  if (await page.isVisible('#nextBtn')) await page.click('#nextBtn');
}

async function answerMc(page, indices) {
  await page.waitForSelector('#mcBox:visible');
  for (const ix of indices) await page.check('#mc_' + ix);
  await checkAndNext(page);
}

/** Through Paris, Ixion, Chiron, Schliemann, Judgement — then gate. */
async function answerThroughPreGate(page) {
  await answerMc(page, [2]); // Paris
  await page.waitForSelector('#answer:visible');
  await page.fill('#answer', 'it was Ixion');
  await checkAndNext(page);
  await page.fill('#answer', 'Cheiron');
  await checkAndNext(page);
  await page.fill('#answer', 'Pelops');
  await checkAndNext(page);
  await page.waitForSelector('#answerLong:visible');
  await page.fill('#answerLong', 'excavated Troy');
  await checkAndNext(page);
  await page.fill('#answerLong', 'judgement of paris');
  await checkAndNext(page);
}

async function finishAfterGateNormal(page) {
  // Earth-born multi-MC
  await answerMc(page, [0, 2, 4]);
  // Atreus, Troy, Argives as normal MC
  await answerMc(page, [0, 1, 3, 5, 6]); // Atreus
  await answerMc(page, [0, 1, 3, 5, 6]); // Troy
  await answerMc(page, [1, 3, 5, 7, 9]); // not on Achilles' side
  await page.waitForSelector('#cloudBox:visible');
  const inputs = page.locator('#cloudBox input');
  await inputs.nth(0).fill('wrath');
  await inputs.nth(1).fill('pride');
  await checkAndNext(page);
}

const app = await startServer(8765);
const browser = await playwright.chromium.launch({ headless: true });
const page = await browser.newPage();

try {
  await page.goto(app.base + '/quiz/self.html?quiz=lecture-review-1', { waitUntil: 'networkidle' });
  await page.waitForSelector('#startBtn:not(.hidden):not([disabled])', { timeout: 10000 });
  assert.strictEqual(await page.locator('#hardModeSelf').count(), 0, 'hardModeSelf toggle must be removed');
  assert.strictEqual(await page.locator('#quizSelect, select').count(), 0, 'self-study page must not offer a quiz dropdown');
  await page.click('#startBtn');

  await answerThroughPreGate(page);

  await page.waitForSelector('#hmGateBox:visible');
  assert.ok(/Hard Mode/i.test(await page.textContent('#prompt')));
  await page.click('#hmGateChooseMc');

  await finishAfterGateNormal(page);

  await page.waitForSelector('#done', { timeout: 10000 });
  const score = (await page.textContent('#scoreLine')).trim();
  console.log('self-quiz branch(a) E2E: OK —', score);
  assert.ok(/got/i.test(score));

  const review = await page.textContent('#selfReviewList');
  assert.ok(/Your answer/i.test(review), 'self review missing your answer');
  assert.ok(/Ixion|Aphrodite|Argives|Troy|wrath|Nestor|Cecrops|Erechtheus/i.test(review), 'self review missing content');
  assert.ok(!/Hard Mode\?/i.test(review), 'gate must not appear in review');
  assert.ok(/Correct|Incorrect|No mark|Partial/i.test(review), 'self review missing marks');
  await page.screenshot({ path: path.join(shotsDir, 'self-review.png'), fullPage: true });
  console.log('SHOT: self-review.png');
} finally {
  await browser.close();
  await app.stop();
}

// ---- Hard Mode branch (b) — single textarea ----
{
  const browser2 = await playwright.chromium.launch({ headless: true });
  const page2 = await browser2.newPage();
  const app2 = await startServer(8766);
  try {
    await page2.goto(app2.base + '/quiz/self.html?quiz=lecture-review-1', { waitUntil: 'networkidle' });
    await page2.waitForSelector('#startBtn:not(.hidden):not([disabled])', { timeout: 10000 });
    await page2.click('#startBtn');

    await answerThroughPreGate(page2);

    await page2.waitForSelector('#hmGateBox:visible');
    await page2.click('#hmGateChooseType');

    // Earth-born — Hard Mode typing (aliases)
    await page2.waitForSelector('#hardMcBox textarea.hard-entry:visible');
    assert.strictEqual(await page2.locator('button.hard-add').count(), 0, 'no Add button');
    assert.strictEqual(await page2.locator('.hard-count-hint').count(), 0, 'no duplicate hard-count hint');
    assert.ok(/Name as many as you can/i.test(await page2.textContent('#typeHint')));
    // Empty sample text in the box
    assert.strictEqual(await page2.getAttribute('#hardMcBox textarea.hard-entry', 'placeholder'), null);
    await page2.fill(
      '#hardMcBox textarea.hard-entry',
      'Kekrops, Erechtheus Erichthonios'
    );
    await page2.click('#checkBtn');
    await page2.waitForSelector('#feedback:not(.hidden)');
    assert.ok(/Correct/i.test(await page2.textContent('#feedback')));
    await page2.click('#nextBtn');

    // Atreus — single hard textarea, space+comma mix
    await page2.waitForSelector('#hardMcBox textarea.hard-entry:visible');
    assert.ok(/Name as many as you can/i.test(await page2.textContent('#typeHint')));
    await page2.fill(
      '#hardMcBox textarea.hard-entry',
      'Klytaimnestra Elektra, Agamemnon Menelaos Orestes'
    );
    await page2.click('#checkBtn');
    await page2.waitForSelector('#feedback:not(.hidden)');
    const fb = await page2.textContent('#feedback');
    assert.ok(/Correct|You typed/i.test(fb), fb);
    await page2.screenshot({ path: path.join(shotsDir, 'hard-mode-self.png'), fullPage: true });
    console.log('SHOT: hard-mode-self.png');

    await page2.click('#nextBtn');
    // Troy
    await page2.waitForSelector('#hardMcBox textarea.hard-entry:visible');
    await page2.fill('#hardMcBox textarea.hard-entry', 'Hector, Priam, Hecuba, Cassandra, Andromache');
    await page2.click('#checkBtn');
    await page2.waitForSelector('#feedback:not(.hidden)');
    assert.ok(/Correct/i.test(await page2.textContent('#feedback')));

    await page2.click('#nextBtn');
    // Argives — long list + multi-word alias
    await page2.waitForSelector('#hardMcBox textarea.hard-entry:visible');
    await page2.fill(
      '#hardMcBox textarea.hard-entry',
      'Hektor Alexandros Aineias Priamos Sarpedon'
    );
    await page2.click('#checkBtn');
    await page2.waitForSelector('#feedback:not(.hidden)');
    assert.ok(/Correct/i.test(await page2.textContent('#feedback')));
    console.log('self-quiz hard-mode branch(b) E2E: OK');
  } finally {
    await browser2.close();
    await app2.stop();
  }
}

// ---- Weekly self-study picker shows only unlocked quizzes ----
{
  const browser3 = await playwright.chromium.launch({ headless: true });
  const page3 = await browser3.newPage();
  const app3 = await startServer(8768);
  try {
    await page3.goto(app3.base + '/quiz/self.html', { waitUntil: 'networkidle' });
    await page3.waitForSelector('#unlockEmpty', { timeout: 10000 });
    assert.strictEqual(await page3.locator('#quizSelect, select').count(), 0, 'weekly picker must not use a dropdown');
    assert.ok(/No self-study quizzes are unlocked yet/i.test(await page3.textContent('#unlockCatalog')));
    assert.ok(await page3.locator('#startBtn').isHidden(), 'Begin stays hidden until an unlocked quiz is opened');

    await page3.goto(app3.base + '/quiz/self.html?quiz=lecture-review-1&weekly=1&week=1&section=1', { waitUntil: 'networkidle' });
    await page3.waitForSelector('#loadError:not(.hidden)', { timeout: 10000 });
    assert.ok(/locked/i.test(await page3.textContent('#loadError')));
    assert.ok(await page3.locator('#startBtn').isHidden());

    const cookie = await hostLogin(app3.base);
    const hdr = hostHeaders(cookie);
    const assigned = await api(app3.base, '/api/host/weeks/1', {
      method: 'POST',
      headers: hdr,
      body: { quizId: 'lecture-review-1' },
    });
    assert.equal(assigned.status, 200, JSON.stringify(assigned.data));
    const unlocked = await api(app3.base, '/api/host/self-study', {
      method: 'POST',
      headers: hdr,
      body: { sectionId: 1, weekNumber: 1, quizId: 'lecture-review-1', unlocked: true },
    });
    assert.equal(unlocked.status, 200, JSON.stringify(unlocked.data));

    await page3.goto(app3.base + '/quiz/self.html', { waitUntil: 'networkidle' });
    await page3.waitForSelector('#unlockCatalog a', { timeout: 10000 });
    const href = await page3.getAttribute('#unlockCatalog a', 'href');
    assert.ok(/quiz=lecture-review-1/.test(href) && /weekly=1/.test(href) && /week=1/.test(href) && /section=1/.test(href), href);
    assert.strictEqual(await page3.locator('#unlockCatalog a').count(), 1);

    await page3.goto(app3.base + '/quiz/self.html?quiz=lecture-review-1&weekly=1&week=1&section=1', { waitUntil: 'networkidle' });
    await page3.waitForSelector('#startBtn:not(.hidden):not([disabled])', { timeout: 10000 });
    assert.ok(/lecture-review-1|Heroes|Iliad/i.test(await page3.textContent('#quizMeta')));
    console.log('weekly self-study unlock picker: OK');
  } finally {
    await browser3.close();
    await app3.stop();
  }
}

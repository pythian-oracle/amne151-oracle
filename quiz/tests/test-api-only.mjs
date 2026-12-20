/**
 * Production API-only mode: health JSON, static 404s, CORS for GitHub Pages.
 */
import assert from 'node:assert/strict';
import { startServer, api } from './helpers.mjs';

const PORT = 8797;
const server = await startServer(PORT, { serveStatic: false });
const base = server.base;
const PAGES = 'https://pythian-oracle.github.io';

try {
  const root = await fetch(base + '/');
  assert.equal(root.status, 200);
  assert.match(root.headers.get('content-type') || '', /application\/json/);
  assert.deepEqual(await root.json(), { ok: true, service: 'amne151-sphinx-api' });

  const health = await fetch(base + '/health');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, service: 'amne151-sphinx-api' });

  const index = await fetch(base + '/index.html');
  assert.equal(index.status, 404, 'production must not serve index.html');
  const host = await fetch(base + '/quiz/host.html');
  assert.equal(host.status, 404, 'production must not serve quiz/host.html');
  const css = await fetch(base + '/style.css');
  assert.equal(css.status, 404, 'production must not serve style.css');
  const play = await fetch(base + '/quiz/play.html');
  assert.equal(play.status, 404, 'production must not serve quiz/play.html');
  const quizJson = await fetch(base + '/quiz/quizzes/lecture-review-1.json');
  assert.equal(quizJson.status, 404, 'quiz JSON must stay blocked');

  const apiHealth = await fetch(base + '/api/health', { headers: { origin: PAGES } });
  assert.equal(apiHealth.status, 200);
  assert.equal(apiHealth.headers.get('access-control-allow-origin'), PAGES);
  assert.equal((await apiHealth.json()).ok, true);

  const pagesRoot = await fetch(base + '/', { headers: { origin: PAGES } });
  assert.equal(pagesRoot.status, 200);
  assert.equal(pagesRoot.headers.get('access-control-allow-origin'), PAGES);

  const unlocks = await api(base, '/api/self-study', { headers: { origin: PAGES } });
  assert.equal(unlocks.status, 200);
  assert.ok(Array.isArray(unlocks.data.unlocks));

  console.log('test-api-only: ok');
} finally {
  await server.stop();
}

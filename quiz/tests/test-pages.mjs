/**
 * Split hosting: CORS allowlist, preflight, Bearer host auth, CSV, subpath URLs.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { startServer, api, HOST_SECRET, ROOT } from './helpers.mjs';

const PORT = 8796;
const server = await startServer(PORT);
const base = server.base;
const PAGES = 'https://pythian-oracle.github.io';
const EVIL = 'https://evil.example';

function loadApi(location) {
  const store = new Map();
  const context = {
    window: {},
    location,
    sessionStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    },
    fetch: async () => ({ ok: true, headers: { get: () => 'application/json' }, json: async () => ({}) }),
    URL,
    document: { createElement: () => ({}), body: { appendChild() {} } },
    setTimeout,
  };
  context.window = context;
  vm.runInNewContext(
    // api.js is written as a browser IIFE
    globalThis.__apiSource,
    context,
  );
  return context.SphinxApi;
}

try {
  globalThis.__apiSource = await readFile(path.join(ROOT, 'quiz', 'api.js'), 'utf8');

  const pagesApi = loadApi({
    hostname: 'pythian-oracle.github.io',
    href: 'https://pythian-oracle.github.io/amne151-oracle/quiz/host.html',
  });
  assert.equal(pagesApi.apiBase(), 'https://amne-oracle.apps.grok.bot');
  const join = new URL('play.html', 'https://pythian-oracle.github.io/amne151-oracle/quiz/host.html');
  join.searchParams.set('room', 'WXYZ');
  assert.equal(join.href, 'https://pythian-oracle.github.io/amne151-oracle/quiz/play.html?room=WXYZ');
  assert.equal(
    pagesApi.pageUrl('play.html?room=WXYZ'),
    'https://pythian-oracle.github.io/amne151-oracle/quiz/play.html?room=WXYZ',
  );
  assert.equal(pagesApi.pageUrl('host-login.html').includes('grok.bot'), false);

  const localApi = loadApi({ hostname: '127.0.0.1', href: 'http://127.0.0.1:3000/quiz/host.html' });
  assert.equal(localApi.apiBase(), '');
  const grokApi = loadApi({
    hostname: 'amne-oracle.apps.grok.bot',
    href: 'https://amne-oracle.apps.grok.bot/quiz/host.html',
  });
  assert.equal(grokApi.apiBase(), '');

  const allowed = await fetch(base + '/api/health', { headers: { origin: PAGES } });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get('access-control-allow-origin'), PAGES);
  assert.equal(allowed.headers.get('vary'), 'Origin');
  assert.notEqual(allowed.headers.get('access-control-allow-origin'), '*');

  const grokOrigin = await fetch(base + '/api/health', {
    headers: { origin: 'https://amne-oracle.apps.grok.bot' },
  });
  assert.equal(grokOrigin.headers.get('access-control-allow-origin'), 'https://amne-oracle.apps.grok.bot');

  const denied = await fetch(base + '/api/health', { headers: { origin: EVIL } });
  assert.equal(denied.status, 200);
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
  assert.equal(denied.headers.get('vary'), 'Origin');

  const preflight = await fetch(base + '/api/host/login', {
    method: 'OPTIONS',
    headers: {
      origin: PAGES,
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type,authorization,x-sphinx-request',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), PAGES);
  assert.equal(preflight.headers.get('access-control-allow-methods'), 'GET, POST, PATCH, OPTIONS');
  assert.match(preflight.headers.get('access-control-allow-headers') || '', /Authorization/);
  assert.match(preflight.headers.get('access-control-allow-headers') || '', /X-Sphinx-Request/);
  assert.match(preflight.headers.get('access-control-allow-headers') || '', /X-Sphinx-Host/);
  assert.match(preflight.headers.get('access-control-allow-headers') || '', /X-Sphinx-Room-Token/);
  assert.match(preflight.headers.get('access-control-allow-headers') || '', /X-Player-Token/);
  assert.equal(preflight.headers.get('vary'), 'Origin');

  const badPreflight = await fetch(base + '/api/host/login', {
    method: 'OPTIONS',
    headers: { origin: EVIL, 'access-control-request-method': 'POST' },
  });
  assert.equal(badPreflight.status, 403);
  assert.equal(badPreflight.headers.get('access-control-allow-origin'), null);

  const pagesLogin = await api(base, '/api/host/login', {
    method: 'POST',
    headers: { origin: PAGES },
    body: { secret: HOST_SECRET },
  });
  assert.equal(pagesLogin.status, 200, JSON.stringify(pagesLogin.data));
  assert.equal(typeof pagesLogin.data.token, 'string');
  assert.ok(pagesLogin.data.token.includes('.'));
  assert.equal(pagesLogin.res.headers.get('access-control-allow-origin'), PAGES);

  const evilLogin = await api(base, '/api/host/login', {
    method: 'POST',
    headers: { origin: EVIL },
    body: { secret: HOST_SECRET },
  });
  assert.equal(evilLogin.status, 403, 'unallowlisted origins must fail CSRF');

  const me = await api(base, '/api/host/me', {
    headers: { origin: PAGES, authorization: 'Bearer ' + pagesLogin.data.token },
  });
  assert.equal(me.status, 200);
  assert.equal(me.data.ok, true);

  const locked = await api(base, '/api/host/scorebook?section=all', {
    headers: { origin: PAGES },
  });
  assert.equal(locked.status, 401);

  const csv = await fetch(base + '/api/host/scorebook.csv?section=all', {
    headers: {
      origin: PAGES,
      authorization: 'Bearer ' + pagesLogin.data.token,
    },
  });
  assert.equal(csv.status, 200);
  assert.equal(csv.headers.get('access-control-allow-origin'), PAGES);
  const csvText = await csv.text();
  assert.ok(csvText.charCodeAt(0) === 0xfeff || csvText.includes('Student') || csvText.includes('Week'));

  const blockedQuiz = await fetch(base + '/quiz/quizzes/lecture-review-1.json');
  assert.equal(blockedQuiz.status, 404);

  console.log('test-pages: ok');
} finally {
  await server.stop();
}

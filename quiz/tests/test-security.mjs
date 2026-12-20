/**
 * Header player tokens, query-string token rejection, CORS, and rate-limit IP handling.
 */
import assert from 'node:assert/strict';
import { startServer, api, hostLogin, hostHeaders } from './helpers.mjs';

const PORT = 8798;
const server = await startServer(PORT);
const base = server.base;
const PAGES = 'https://pythian-oracle.github.io';

try {
  const cookie = await hostLogin(base);
  const hdr = hostHeaders(cookie);
  const created = await api(base, '/api/host/sessions', {
    method: 'POST',
    headers: hdr,
    body: { sectionId: 1, weekNumber: 2, quizId: 'lecture-review-1' },
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const room = created.data.roomCode;
  const hostToken = created.data.hostToken;

  const join = await api(base, '/api/rooms/' + room + '/join', {
    method: 'POST',
    body: { name: 'Header Token Student' },
  });
  assert.equal(join.status, 200, JSON.stringify(join.data));
  const playerToken = join.data.playerToken;

  const headerPlay = await api(base, '/api/rooms/' + room + '/play', {
    headers: { 'x-player-token': playerToken },
  });
  assert.equal(headerPlay.status, 200, JSON.stringify(headerPlay.data));
  assert.equal(headerPlay.data.displayName, 'Header Token Student');

  const headerQuiz = await api(base, '/api/rooms/' + room + '/quiz', {
    headers: { 'x-player-token': playerToken },
  });
  assert.equal(headerQuiz.status, 200);

  const queryPlay = await api(base, '/api/rooms/' + room + '/play?token=' + encodeURIComponent(playerToken));
  assert.equal(queryPlay.status, 401, 'query-string player tokens must be ignored');
  const queryQuiz = await api(base, '/api/rooms/' + room + '/quiz?playerToken=' + encodeURIComponent(playerToken));
  assert.equal(queryQuiz.status, 401, 'query-string playerToken must be ignored');

  const headerAnswer = await api(base, '/api/rooms/' + room + '/answer', {
    method: 'POST',
    headers: { 'x-player-token': playerToken },
    body: { payload: { kind: 'mc', choiceStr: '2', raw: 'Aphrodite' } },
  });
  assert.equal(headerAnswer.status, 200, JSON.stringify(headerAnswer.data));

  const hostHeader = await api(base, '/api/host/sessions/' + room, {
    headers: { ...hdr, 'x-sphinx-room-token': hostToken },
  });
  assert.equal(hostHeader.status, 200, JSON.stringify(hostHeader.data));
  const hostQuery = await api(base, '/api/host/sessions/' + room + '?hostToken=' + encodeURIComponent(hostToken), {
    headers: hdr,
  });
  assert.equal(hostQuery.status, 403, 'query-string host tokens must be ignored');

  const preflight = await fetch(base + '/api/rooms/' + room + '/play', {
    method: 'OPTIONS',
    headers: {
      origin: PAGES,
      'access-control-request-method': 'GET',
      'access-control-request-headers': 'x-player-token,x-sphinx-request',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), PAGES);
  assert.match(preflight.headers.get('access-control-allow-headers') || '', /X-Player-Token/);
  assert.notEqual(preflight.headers.get('access-control-allow-origin'), '*');

  let limited = false;
  for (let i = 0; i < 90; i++) {
    const r = await fetch(base + '/api/rooms/ZZZZ/join', {
      method: 'POST',
      headers: {
        origin: base,
        'content-type': 'application/json',
        'x-sphinx-request': '1',
        'x-forwarded-for': '203.0.113.' + (i % 200),
        'x-real-ip': '198.51.100.' + (i % 200),
      },
      body: JSON.stringify({ name: 'Spoof Student ' + i }),
    });
    if (r.status === 429) {
      limited = true;
      break;
    }
  }
  assert.equal(limited, true, 'join rate limit must still trip');

  const spoofed = await fetch(base + '/api/rooms/ZZZZ/join', {
    method: 'POST',
    headers: {
      origin: base,
      'content-type': 'application/json',
      'x-sphinx-request': '1',
      'x-forwarded-for': '192.0.2.88',
      'x-real-ip': '192.0.2.89',
    },
    body: JSON.stringify({ name: 'Spoof Bypass Student' }),
  });
  assert.equal(spoofed.status, 429, 'spoofed forwarded IP headers must not reset the rate limit');

  console.log('test-security: ok');
} finally {
  await server.stop();
}

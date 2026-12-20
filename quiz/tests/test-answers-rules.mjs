/**
 * Answer payload validation on the Term 2 API (replaces Firebase rules probes).
 */
import { startServer, api, hostLogin, hostHeaders } from './helpers.mjs';

const PORT = 8767;
const app = await startServer(PORT);
const base = app.base;
let failed = false;

try {
  const cookie = await hostLogin(base);
  const hdr = hostHeaders(cookie);
  const created = await api(base, '/api/host/sessions', {
    method: 'POST',
    headers: hdr,
    body: { sectionId: 1, weekNumber: 1, quizId: 'lecture-review-1' },
  });
  const room = created.data.roomCode;
  console.log('ROOM', room);

  const join = await api(base, '/api/rooms/' + room + '/join', {
    method: 'POST',
    body: { name: 'Probe Student Name' },
  });
  const token = join.data.playerToken;
  const results = {};

  async function tryAnswer(label, payload) {
    const r = await api(base, '/api/rooms/' + room + '/answer', {
      method: 'POST',
      body: { playerToken: token, payload },
    });
    results[label] = r.status === 200 ? 'OK' : (r.data.error || r.status);
  }

  await tryAnswer('mc_choiceStr', { kind: 'mc', choiceStr: '2', raw: 'Aphrodite' });
  await tryAnswer('short_needs_reveal_block', { kind: 'short', raw: 'Ixion' });

  const noToken = await api(base, '/api/rooms/' + room + '/answer', {
    method: 'POST',
    body: { payload: { kind: 'mc', choiceStr: '1' } },
  });
  results.answer_without_token = noToken.status === 200 ? 'OK (unexpected)' : (noToken.data.error || noToken.status);

  const hostState = await fetch(base + '/api/host/sessions/' + room);
  results.host_state_unauth = hostState.status;

  const endUnauth = await api(base, '/api/host/sessions/' + room + '/end', {
    method: 'POST',
    body: {},
  });
  results.end_as_student = endUnauth.status;

  const endNoRoomToken = await api(base, '/api/host/sessions/' + room + '/end', {
    method: 'POST',
    headers: hdr,
    body: {},
  });
  results.end_without_host_token = endNoRoomToken.status;

  console.log(JSON.stringify(results, null, 2));
  if (results.mc_choiceStr !== 'OK') throw new Error('MC answer should be accepted');
  if (results.answer_without_token === 'OK (unexpected)') throw new Error('answer without token must fail');
  if (results.host_state_unauth !== 401) throw new Error('host state must be protected');
  if (results.end_as_student !== 401) throw new Error('students must not end sessions');
  if (results.end_without_host_token !== 403) throw new Error('host end without room token must fail');

  await api(base, '/api/host/sessions/' + room + '/end', {
    method: 'POST',
    headers: hdr,
    body: { hostToken: created.data.hostToken },
  });
  console.log('ANSWERS_API_PASS');
} catch (e) {
  failed = true;
  console.error('ANSWERS_API_FAIL', e);
} finally {
  await app.stop();
}
process.exit(failed ? 1 : 0);

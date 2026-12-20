/**
 * API coverage: real-name join/reconnect, 3×12 scorebook, CSV, host auth, self-study isolation.
 */
import assert from 'node:assert/strict';
import { startServer, api, hostLogin, hostHeaders } from './helpers.mjs';

const PORT = 8791;
const server = await startServer(PORT);
const base = server.base;

try {
  const health = await api(base, '/api/health');
  assert.equal(health.status, 200);

  const locked = await api(base, '/api/host/scorebook?section=all');
  assert.equal(locked.status, 401, 'scorebook must require host auth');
  const lockedCsv = await fetch(base + '/api/host/scorebook.csv?section=all');
  assert.equal(lockedCsv.status, 401);
  const lockedStart = await api(base, '/api/host/sessions', {
    method: 'POST',
    body: { sectionId: 1, weekNumber: 1, quizId: 'lecture-review-1' },
  });
  assert.equal(lockedStart.status, 401);

  const cookie = await hostLogin(base);
  const hdr = hostHeaders(cookie);

  const catalog = await api(base, '/api/host/catalog', { headers: hdr });
  assert.equal(catalog.status, 200);
  assert.equal(catalog.data.sections.length, 3);
  assert.equal(catalog.data.weeks.length, 12);

  const renamed = await api(base, '/api/host/sections/1', {
    method: 'POST',
    headers: hdr,
    body: { name: '201' },
  });
  assert.equal(renamed.data.name, '201');

  async function runWeek(sectionId, week, name) {
    const created = await api(base, '/api/host/sessions', {
      method: 'POST',
      headers: hdr,
      body: { sectionId, weekNumber: week, quizId: 'lecture-review-1' },
    });
    assert.equal(created.status, 200, JSON.stringify(created.data));
    const room = created.data.roomCode;
    const join = await api(base, '/api/rooms/' + room + '/join', {
      method: 'POST',
      body: { name },
    });
    assert.equal(join.status, 200, JSON.stringify(join.data));
    const token = join.data.playerToken;
    const again = await api(base, '/api/rooms/' + room + '/join', {
      method: 'POST',
      body: { name: '  ' + name.toUpperCase() + '  ', playerToken: token },
    });
    assert.equal(again.data.studentId, join.data.studentId);
    assert.equal(again.data.reconnected, true);
    const byName = await api(base, '/api/rooms/' + room + '/join', {
      method: 'POST',
      body: { name: name.toLowerCase() },
    });
    assert.equal(byName.status, 409, 'duplicate name without player token must be rejected');

    await api(base, '/api/rooms/' + room + '/answer', {
      method: 'POST',
      body: { playerToken: token, payload: { kind: 'mc', choiceStr: '2', raw: 'Aphrodite' } },
    });
    const ended = await api(base, '/api/host/sessions/' + room + '/end', {
      method: 'POST',
      headers: hdr,
      body: { hostToken: created.data.hostToken },
    });
    assert.equal(ended.status, 200);
    return join.data;
  }

  const a1 = await runWeek(1, 1, 'Mary Anne O\'Connor');
  const a2 = await runWeek(1, 2, 'Mary Anne O\'Connor');
  assert.equal(a1.studentId, a2.studentId, 'same student matched across weeks');
  await runWeek(2, 1, 'Priam of Troy');
  await runWeek(3, 12, 'Helen of Sparta');

  const bookAll = await api(base, '/api/host/scorebook?section=all', { headers: hdr });
  assert.equal(bookAll.status, 200);
  assert.equal(bookAll.data.rows.length, 3);
  const mary = bookAll.data.rows.find((r) => r.name.includes('Mary Anne'));
  assert.ok(mary);
  assert.equal(mary.weeks[1].attended, true);
  assert.equal(mary.weeks[2].attended, true);
  assert.ok(mary.weeks[1].score > 0);
  assert.equal(mary.sectionName, '201');

  const book1 = await api(base, '/api/host/scorebook?section=1', { headers: hdr });
  assert.equal(book1.data.rows.length, 1);

  const csv = await fetch(base + '/api/host/scorebook.csv?section=all', { headers: hdr });
  assert.equal(csv.status, 200);
  const csvBuf = Buffer.from(await csv.arrayBuffer());
  assert.ok(csvBuf[0] === 0xEF && csvBuf[1] === 0xBB && csvBuf[2] === 0xBF, 'CSV should start with UTF-8 BOM for Numbers');
  const csvText = csvBuf.toString('utf8');
  assert.ok(csvText.includes('Week 12 Score'));
  assert.ok(csvText.includes('Mary Anne O\'Connor'));
  assert.ok(csvText.includes('Helen of Sparta'));
  assert.ok(csvText.includes('Present'));

  const unlocks = await api(base, '/api/self-study');
  assert.ok(unlocks.data.unlocks.some((u) => u.week_number === 1 && u.section_id === 1));

  const before = await api(base, '/api/host/scorebook?section=1', { headers: hdr });
  const liveScore = before.data.rows[0].weeks[1].score;
  const lockedWeekly = await api(base, '/api/self-study/check?weekly=1&quiz=lecture-review-3&section=1&week=4');
  assert.equal(lockedWeekly.data.allowed, false);

  await api(base, '/api/host/self-study', {
    method: 'POST',
    headers: hdr,
    body: { sectionId: 1, weekNumber: 4, quizId: 'lecture-review-3', unlocked: true },
  });
  const openWeekly = await api(base, '/api/self-study/check?weekly=1&quiz=lecture-review-3&section=1&week=4');
  assert.equal(openWeekly.data.allowed, true);

  const after = await api(base, '/api/host/scorebook?section=1', { headers: hdr });
  assert.equal(after.data.rows[0].weeks[1].score, liveScore, 'self-study unlock must not change live scores');
  assert.equal(after.data.rows[0].weeks[4].attended, false, 'self-study must not mark attendance');

  const studentCsv = await fetch(base + '/api/host/scorebook.csv?section=1');
  assert.equal(studentCsv.status, 401);

  const created = await api(base, '/api/host/sessions', {
    method: 'POST',
    headers: hdr,
    body: { sectionId: 2, weekNumber: 3, quizId: 'lecture-review-1' },
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const room = created.data.roomCode;

  const stateNoRoomToken = await api(base, '/api/host/sessions/' + room, { headers: hdr });
  assert.equal(stateNoRoomToken.status, 403, 'host room state requires the room token');
  const stateWithRoomToken = await api(base, '/api/host/sessions/' + room, {
    headers: { ...hdr, 'x-sphinx-room-token': created.data.hostToken },
  });
  assert.equal(stateWithRoomToken.status, 200);

  const missingToken = await api(base, '/api/host/sessions/' + room + '/meta', {
    method: 'POST',
    headers: hdr,
    body: { patch: { revealed: true } },
  });
  assert.equal(missingToken.status, 403, 'missing hostToken must be rejected');

  const blankToken = await api(base, '/api/host/sessions/' + room + '/end', {
    method: 'POST',
    headers: hdr,
    body: { hostToken: '   ' },
  });
  assert.equal(blankToken.status, 403, 'blank hostToken must be rejected');

  const wrongToken = await api(base, '/api/host/sessions/' + room + '/end', {
    method: 'POST',
    headers: hdr,
    body: { hostToken: 'not-the-room-token' },
  });
  assert.equal(wrongToken.status, 403, 'mismatched hostToken must be rejected');

  const noCsrf = await fetch(base + '/api/host/sessions', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ sectionId: 3, weekNumber: 3, quizId: 'lecture-review-1' }),
  });
  assert.equal(noCsrf.status, 403, 'POST without Origin/Sec-Fetch-Site/marker must be rejected');

  const staticQuiz = await fetch(base + '/quiz/quizzes/lecture-review-1.json');
  assert.equal(staticQuiz.status, 404, 'static quiz JSON must not be served');

  const publicQuiz = await api(base, '/api/quizzes/lecture-review-1');
  assert.equal(publicQuiz.status, 200);
  assert.equal(publicQuiz.data.id, 'lecture-review-1');
  assert.ok(publicQuiz.data.questions.every((q) => q.accepted == null && q.correct == null && q.modelAnswer == null && q.aliases == null),
    'public quiz endpoint must not include answer keys');

  const lockedQuiz = await api(base, '/api/self-study/quiz?quiz=lecture-review-3-mc&section=2&week=5');
  assert.equal(lockedQuiz.status, 403, 'locked weekly quiz JSON must be refused');
  const lockedGrade = await api(base, '/api/self-study/grade', {
    method: 'POST',
    body: { quizId: 'lecture-review-3-mc', index: 0, section: 2, week: 5, answer: { choices: [1] } },
  });
  assert.equal(lockedGrade.status, 403, 'grade must enforce weekly lock even without weekly:true');

  await api(base, '/api/host/self-study', {
    method: 'POST',
    headers: hdr,
    body: { sectionId: 2, weekNumber: 5, quizId: 'lecture-review-3-mc', unlocked: true },
  });
  const unlockedQuiz = await api(base, '/api/self-study/quiz?quiz=lecture-review-3-mc&section=2&week=5');
  assert.equal(unlockedQuiz.status, 200);
  assert.equal(unlockedQuiz.data.id, 'lecture-review-3-mc');
  assert.ok(unlockedQuiz.data.questions.every((q) => q.accepted == null && q.correct == null && q.modelAnswer == null),
    'self-study quiz payload must not include answer keys before check');

  const graded = await api(base, '/api/self-study/grade', {
    method: 'POST',
    body: { quizId: 'lecture-review-1', index: 1, answer: { raw: 'Ixion' } },
  });
  assert.equal(graded.status, 200);
  assert.equal(graded.data.ok, true);

  const join = await api(base, '/api/rooms/' + room + '/join', {
    method: 'POST',
    body: { name: 'Live Quiz Reader' },
  });
  const liveQuiz = await api(base, '/api/rooms/' + room + '/quiz', {
    headers: { 'x-player-token': join.data.playerToken },
  });
  assert.equal(liveQuiz.status, 200);
  assert.equal(liveQuiz.data.id, 'lecture-review-1');
  assert.ok(liveQuiz.data.questions.every((q) => q.accepted == null && q.correct == null && q.modelAnswer == null && q.aliases == null),
    'live player quiz must not include answer keys before reveal');
  const play = await api(base, '/api/rooms/' + room + '/play', {
    headers: { 'x-player-token': join.data.playerToken },
  });
  assert.equal(play.status, 200);
  assert.ok((play.data.quiz.questions || []).every((q) => q.accepted == null && q.correct == null && q.modelAnswer == null),
    'play state must not include answer keys before reveal');

  const ended = await api(base, '/api/host/sessions/' + room + '/end', {
    method: 'POST',
    headers: hdr,
    body: { hostToken: created.data.hostToken },
  });
  assert.equal(ended.status, 200);

  let limited = 0;
  for (let i = 0; i < 90; i++) {
    const r = await api(base, '/api/rooms/ZZZZ/join', {
      method: 'POST',
      body: { name: 'Rate Limit Student ' + i },
    });
    if (r.status === 429) { limited = r.status; break; }
  }
  assert.equal(limited, 429, 'join endpoint must rate-limit');

  console.log('API_TERM2_PASS');
} catch (err) {
  console.error('API_TERM2_FAIL', err);
  process.exitCode = 1;
} finally {
  await server.stop();
}

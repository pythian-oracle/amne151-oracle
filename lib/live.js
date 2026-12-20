import crypto from "node:crypto";
import { sql, withTransaction } from "./db.js";
import { loadQuiz, sanitizeQuizForPlayer } from "./quizzes.js";
import { quizNormalize, realNameKey, sanitizeRealName } from "./names.js";

const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ";

function randomCode(len = 4) {
  const buf = crypto.randomBytes(len);
  let out = "";
  for (let i = 0; i < len; i++) out += ROOM_ALPHABET[buf[i] % ROOM_ALPHABET.length];
  return out;
}

function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString("hex");
}

function asObject(value) {
  if (!value) return {};
  if (typeof value === "string") {
    try { return JSON.parse(value); } catch { return {}; }
  }
  return value;
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function tokensMatch(expected, given) {
  const a = Buffer.from(String(expected || ""), "utf8");
  const b = Buffer.from(String(given || ""), "utf8");
  if (!a.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function requireHostToken(session, hostToken) {
  const token = String(hostToken || "").trim();
  if (!token || !tokensMatch(session.host_token, token)) {
    throw httpError(403, "Host token does not match this room.");
  }
}

async function uniqueRoomCode() {
  for (let i = 0; i < 20; i++) {
    const code = randomCode(4);
    const rows = await sql("SELECT id FROM sessions WHERE room_code = $1 AND ended = false", [code]);
    if (!rows.length) return code;
  }
  throw httpError(500, "Could not allocate a room code");
}

export async function getSessionByCode(code, { includeEnded = true } = {}) {
  const room = String(code || "").toUpperCase();
  const rows = includeEnded
    ? await sql(
        `SELECT * FROM sessions WHERE room_code = $1 ORDER BY ended ASC, created_at DESC LIMIT 1`,
        [room],
      )
    : await sql(`SELECT * FROM sessions WHERE room_code = $1 AND ended = false LIMIT 1`, [room]);
  return rows[0] || null;
}

function sessionMeta(row) {
  return {
    quizId: row.quiz_id,
    title: row.quiz_id,
    currentQ: Number(row.current_q) || 0,
    revealed: !!row.revealed,
    phase: row.phase,
    ended: !!row.ended,
    review: !!row.review,
    hardMode: !!row.hard_mode,
    questionOpenedAt: row.question_opened_at == null ? null : Number(row.question_opened_at),
    openedByQ: asObject(row.opened_by_q),
    cloudRounds: asObject(row.cloud_rounds),
    sectionId: Number(row.section_id),
    weekNumber: Number(row.week_number),
    roomCode: row.room_code,
    createdAt: row.created_at,
  };
}

async function playersMap(sessionId) {
  const rows = await sql(
    `SELECT sp.student_id, sp.player_token, s.display_name
     FROM session_players sp
     JOIN students s ON s.id = sp.student_id
     WHERE sp.session_id = $1`,
    [sessionId],
  );
  const players = {};
  for (const row of rows) {
    players[String(row.student_id)] = {
      nick: row.display_name,
      studentId: row.student_id,
    };
  }
  return players;
}

async function answersTree(sessionId) {
  const rows = await sql(
    `SELECT student_id, q_index, payload FROM session_answers WHERE session_id = $1`,
    [sessionId],
  );
  const tree = {};
  for (const row of rows) {
    const q = String(row.q_index);
    if (!tree[q]) tree[q] = {};
    const payload = asObject(row.payload);
    tree[q][String(row.student_id)] = payload;
  }
  return tree;
}

function computeBoard(quiz, players, answers, meta) {
  const N = quizNormalize();
  const opened = meta.openedByQ || {};
  return N.computeLeaderboard(quiz, players, answers, opened);
}

async function persistWeeklyScores(session) {
  const quiz = await loadQuiz(session.quiz_id);
  const players = await playersMap(session.id);
  const answers = await answersTree(session.id);
  const board = computeBoard(quiz, players, answers, sessionMeta(session));
  for (const row of board) {
    await sql(
      `INSERT INTO weekly_records (student_id, section_id, week_number, session_id, attended, score, recorded_at)
       VALUES ($1, $2, $3, $4, true, $5, now())
       ON CONFLICT (student_id, week_number) DO UPDATE SET
         attended = true,
         score = EXCLUDED.score,
         session_id = EXCLUDED.session_id,
         recorded_at = now(),
         section_id = EXCLUDED.section_id`,
      [Number(row.uid), session.section_id, session.week_number, session.id, row.score],
    );
  }
}

export async function createSession({ sectionId, weekNumber, quizId }) {
  const section = Number(sectionId);
  const week = Number(weekNumber);
  if (![1, 2, 3].includes(section)) throw httpError(400, "Choose section 1, 2, or 3");
  if (!(week >= 1 && week <= 12)) throw httpError(400, "Choose a week from 1 to 12");
  const quiz = await loadQuiz(quizId);
  const existing = await sql(
    `SELECT id, room_code FROM sessions WHERE section_id = $1 AND ended = false`,
    [section],
  );
  if (existing.length) {
    throw httpError(409, "Section already has an open room (" + existing[0].room_code + "). End it first.");
  }
  const id = crypto.randomUUID();
  const room = await uniqueRoomCode();
  const hostToken = randomToken();
  const now = Date.now();
  await sql(
    `INSERT INTO sessions (
       id, room_code, host_token, section_id, week_number, quiz_id,
       phase, current_q, revealed, ended, review, hard_mode,
       question_opened_at, opened_by_q, cloud_rounds
     ) VALUES ($1,$2,$3,$4,$5,$6,'question',0,false,false,false,false,$7,$8::jsonb,'{}'::jsonb)`,
    [id, room, hostToken, section, week, quiz.id || quizId, now, JSON.stringify({ 0: now })],
  );
  await sql(
    `INSERT INTO week_quizzes (week_number, quiz_id) VALUES ($1, $2)
     ON CONFLICT (week_number) DO UPDATE SET quiz_id = EXCLUDED.quiz_id`,
    [week, quiz.id || quizId],
  );
  return { id, roomCode: room, hostToken, quizId: quiz.id || quizId, title: quiz.title || quizId };
}

export async function hostState(code) {
  const session = await getSessionByCode(code);
  if (!session) throw httpError(404, "Room not found");
  const quiz = await loadQuiz(session.quiz_id);
  const players = await playersMap(session.id);
  const answers = await answersTree(session.id);
  const meta = sessionMeta(session);
  meta.title = quiz.title || session.quiz_id;
  const board = computeBoard(quiz, players, answers, meta);
  const section = (await sql("SELECT id, name FROM sections WHERE id = $1", [session.section_id]))[0];
  return {
    meta,
    quiz,
    players,
    answers,
    board,
    sectionName: section?.name || ("Section " + session.section_id),
    weekNumber: session.week_number,
  };
}

export async function publicRoom(code) {
  const session = await getSessionByCode(code);
  if (!session) throw httpError(404, "No room with that code. Check the projector.");
  const section = (await sql("SELECT name FROM sections WHERE id = $1", [session.section_id]))[0];
  return {
    roomCode: session.room_code,
    quizId: session.quiz_id,
    ended: !!session.ended,
    sectionName: section?.name || "",
    weekNumber: session.week_number,
  };
}

export async function joinSession(code, { name, playerToken }) {
  const session = await getSessionByCode(code, { includeEnded: false });
  if (!session) {
    const ended = await getSessionByCode(code);
    if (ended?.ended) throw httpError(410, "This room has closed.");
    throw httpError(404, "No room with that code. Check the projector.");
  }
  const display = sanitizeRealName(name);
  const key = realNameKey(name);
  if (!display || key.length < 2) throw httpError(400, "Enter your full name.");

  return withTransaction(async (tx) => {
    if (playerToken) {
      const existingTok = await tx(
        `SELECT sp.student_id, sp.player_token, s.display_name
         FROM session_players sp JOIN students s ON s.id = sp.student_id
         WHERE sp.session_id = $1 AND sp.player_token = $2`,
        [session.id, playerToken],
      );
      if (existingTok[0]) {
        await tx(
          `UPDATE session_players SET last_seen_at = now() WHERE session_id = $1 AND student_id = $2`,
          [session.id, existingTok[0].student_id],
        );
        await tx(
          `INSERT INTO weekly_records (student_id, section_id, week_number, session_id, attended, score)
           VALUES ($1,$2,$3,$4,true,0)
           ON CONFLICT (student_id, week_number) DO UPDATE SET attended = true, session_id = EXCLUDED.session_id`,
          [existingTok[0].student_id, session.section_id, session.week_number, session.id],
        );
        return {
          playerToken: existingTok[0].player_token,
          studentId: existingTok[0].student_id,
          displayName: existingTok[0].display_name,
          reconnected: true,
        };
      }
    }

    let student = (
      await tx(
        `SELECT id, display_name FROM students WHERE section_id = $1 AND name_key = $2`,
        [session.section_id, key],
      )
    )[0];
    if (!student) {
      student = (
        await tx(
          `INSERT INTO students (section_id, display_name, name_key) VALUES ($1,$2,$3)
           RETURNING id, display_name`,
          [session.section_id, display, key],
        )
      )[0];
    }

    const already = (
      await tx(
        `SELECT player_token FROM session_players WHERE session_id = $1 AND student_id = $2`,
        [session.id, student.id],
      )
    )[0];
    const token = already?.player_token || randomToken(18);
    if (already) {
      await tx(
        `UPDATE session_players SET last_seen_at = now() WHERE session_id = $1 AND student_id = $2`,
        [session.id, student.id],
      );
    } else {
      await tx(
        `INSERT INTO session_players (session_id, student_id, player_token) VALUES ($1,$2,$3)`,
        [session.id, student.id, token],
      );
    }
    await tx(
      `INSERT INTO weekly_records (student_id, section_id, week_number, session_id, attended, score)
       VALUES ($1,$2,$3,$4,true,0)
       ON CONFLICT (student_id, week_number) DO UPDATE SET attended = true, session_id = EXCLUDED.session_id`,
      [student.id, session.section_id, session.week_number, session.id],
    );
    return {
      playerToken: token,
      studentId: student.id,
      displayName: student.display_name,
      reconnected: !!already,
    };
  });
}

async function playerFromToken(sessionId, token) {
  if (!token) return null;
  const rows = await sql(
    `SELECT sp.student_id, s.display_name
     FROM session_players sp JOIN students s ON s.id = sp.student_id
     WHERE sp.session_id = $1 AND sp.player_token = $2`,
    [sessionId, token],
  );
  return rows[0] || null;
}

export async function playState(code, playerToken) {
  const session = await getSessionByCode(code);
  if (!session) throw httpError(404, "Room not found");
  const player = await playerFromToken(session.id, playerToken);
  if (!player) throw httpError(401, "Join the room with your name first.");
  await sql(
    `UPDATE session_players SET last_seen_at = now() WHERE session_id = $1 AND student_id = $2`,
    [session.id, player.student_id],
  );
  const quiz = await loadQuiz(session.quiz_id);
  const players = await playersMap(session.id);
  const answers = await answersTree(session.id);
  const meta = sessionMeta(session);
  meta.title = quiz.title || session.quiz_id;
  const board = computeBoard(quiz, players, answers, meta);
  const me = board.find((r) => String(r.uid) === String(player.student_id));
  const myAnswers = {};
  for (const [q, map] of Object.entries(answers)) {
    if (map[String(player.student_id)]) myAnswers[q] = map[String(player.student_id)];
  }
  const revealedAnswers = meta.revealed || meta.review || meta.ended ? answers : {};
  return {
    meta,
    quizId: session.quiz_id,
    quiz: sanitizeQuizForPlayer(quiz, meta),
    displayName: player.display_name,
    studentId: player.student_id,
    myAnswers,
    answers: revealedAnswers,
    score: me ? me.score : 0,
    rank: me ? me.rank : board.length,
    playerCount: board.length,
  };
}

export async function playQuiz(code, playerToken) {
  const session = await getSessionByCode(code);
  if (!session) throw httpError(404, "Room not found");
  const player = await playerFromToken(session.id, playerToken);
  if (!player) throw httpError(401, "Join the room with your name first.");
  const quiz = await loadQuiz(session.quiz_id);
  return sanitizeQuizForPlayer(quiz, sessionMeta(session));
}

function validatePayload(q, payload, meta) {
  const N = quizNormalize();
  const k = N.questionKind(q);
  const at = Date.now();
  if (!payload || typeof payload !== "object") throw httpError(400, "Missing answer");
  if (k === "mc") {
    if (payload.hardMode && payload.raw) {
      const raw = String(payload.raw).slice(0, 280);
      const mapped = N.mapHardModeAnswer(raw, q);
      return {
        kind: "mc",
        choiceStr: mapped.choiceStr || String((q.options || []).length),
        raw,
        norm: N.normalizeAnswer(raw) || mapped.choiceStr || "x",
        hardMode: true,
        at,
      };
    }
    const choiceStr = N.choiceStrFromIndices(
      payload.choices || N.indicesFromChoiceStr(payload.choiceStr),
    );
    if (!choiceStr) throw httpError(400, "Tap at least one option.");
    return {
      kind: "mc",
      choiceStr,
      raw: String(payload.raw || choiceStr).slice(0, 280),
      norm: String(payload.norm || choiceStr).slice(0, 280),
      at,
    };
  }
  if (k === "cloud") {
    const wordsIn = payload.words && typeof payload.words === "object" ? payload.words : {};
    const words = {};
    let n = 0;
    for (const key of Object.keys(wordsIn)) {
      const w = wordsIn[key];
      const raw = String(w?.raw || "").trim();
      if (!raw) continue;
      if (raw.length > 40) throw httpError(400, "Keep each word under 40 characters.");
      const norm = N.normalizeAnswer(raw);
      if (!norm) continue;
      words[n] = { raw, norm };
      n += 1;
    }
    if (!n) throw httpError(400, "Enter at least one word or phrase.");
    if (n > (q.max || 3)) throw httpError(400, "Too many words.");
    return {
      kind: "cloud",
      words,
      raw: Object.values(words).map((w) => w.raw).join(", ").slice(0, 280),
      norm: Object.values(words).map((w) => w.norm).join(" ").slice(0, 280),
      at,
      round: N.cloudRoundFor(meta, Number(meta.currentQ) || 0),
    };
  }
  const raw = String(payload.raw || "").trim();
  if (!raw) throw httpError(400, "Type an answer first.");
  if (raw.length > 280) throw httpError(400, "Keep it under 280 characters.");
  const norm = N.normalizeAnswer(raw);
  if (!norm) throw httpError(400, "That answer is empty after cleaning.");
  return { kind: k === "open" ? "open" : "short", raw, norm, at };
}

export async function submitAnswer(code, playerToken, payload) {
  const session = await getSessionByCode(code, { includeEnded: false });
  if (!session) throw httpError(410, "This room has closed.");
  if (session.revealed) throw httpError(409, "This question is already revealed.");
  const player = await playerFromToken(session.id, playerToken);
  if (!player) throw httpError(401, "Join the room with your name first.");
  const quiz = await loadQuiz(session.quiz_id);
  const qIndex = Number(session.current_q) || 0;
  const q = quiz.questions[qIndex];
  if (!q) throw httpError(400, "No question is open.");
  const N = quizNormalize();
  if (N.isHardModeGate(q)) throw httpError(409, "Waiting for a decision.");
  const clean = validatePayload(q, payload, sessionMeta(session));
  await sql(
    `INSERT INTO session_answers (session_id, student_id, q_index, payload, answered_at)
     VALUES ($1,$2,$3,$4::jsonb,$5)
     ON CONFLICT (session_id, student_id, q_index) DO UPDATE SET
       payload = EXCLUDED.payload, answered_at = EXCLUDED.answered_at`,
    [session.id, player.student_id, qIndex, JSON.stringify(clean), clean.at],
  );
  await persistWeeklyScores(session);
  return { ok: true, at: clean.at };
}

export async function patchSession(code, hostToken, patch) {
  const session = await getSessionByCode(code);
  if (!session) throw httpError(404, "Room not found");
  requireHostToken(session, hostToken);
  if (session.ended) throw httpError(409, "This room has closed.");
  const next = {
    phase: patch.phase ?? session.phase,
    current_q: patch.currentQ ?? session.current_q,
    revealed: patch.revealed ?? session.revealed,
    review: patch.review ?? session.review,
    hard_mode: patch.hardMode ?? session.hard_mode,
    question_opened_at: patch.questionOpenedAt ?? session.question_opened_at,
    opened_by_q: patch.openedByQ ? JSON.stringify(patch.openedByQ) : JSON.stringify(asObject(session.opened_by_q)),
    cloud_rounds: patch.cloudRounds ? JSON.stringify(patch.cloudRounds) : JSON.stringify(asObject(session.cloud_rounds)),
  };
  await sql(
    `UPDATE sessions SET
       phase = $2, current_q = $3, revealed = $4, review = $5, hard_mode = $6,
       question_opened_at = $7, opened_by_q = $8::jsonb, cloud_rounds = $9::jsonb
     WHERE id = $1`,
    [
      session.id,
      next.phase,
      next.current_q,
      !!next.revealed,
      !!next.review,
      !!next.hard_mode,
      next.question_opened_at,
      next.opened_by_q,
      next.cloud_rounds,
    ],
  );
  if (next.revealed) await persistWeeklyScores(session);
  return hostState(code);
}

export async function endSession(code, hostToken) {
  const session = await getSessionByCode(code);
  if (!session) throw httpError(404, "Room not found");
  requireHostToken(session, hostToken);
  await persistWeeklyScores(session);
  await sql(
    `UPDATE sessions SET ended = true, phase = 'ended', ended_at = now() WHERE id = $1`,
    [session.id],
  );
  await sql(
    `INSERT INTO self_study_unlocks (section_id, week_number, quiz_id, unlocked, unlocked_at)
     VALUES ($1,$2,$3,true,now())
     ON CONFLICT (section_id, week_number, quiz_id) DO UPDATE SET unlocked = true, unlocked_at = now()`,
    [session.section_id, session.week_number, session.quiz_id],
  );
  return { ok: true, unlocked: true };
}

export async function requireHostSession(code, hostToken) {
  const session = await getSessionByCode(code);
  if (!session) throw httpError(404, "Room not found");
  requireHostToken(session, hostToken);
  return session;
}

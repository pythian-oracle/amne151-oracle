import { sql } from "./db.js";

function csvEscape(value) {
  const s = String(value ?? "");
  if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

export async function catalog() {
  const sections = await sql("SELECT id, name, sort_order FROM sections ORDER BY sort_order, id");
  const weeks = await sql("SELECT week_number, label FROM weeks ORDER BY week_number");
  const weekQuizzes = await sql("SELECT week_number, quiz_id FROM week_quizzes");
  const unlocks = await sql(
    `SELECT section_id, week_number, quiz_id, unlocked FROM self_study_unlocks ORDER BY section_id, week_number`,
  );
  return { sections, weeks, weekQuizzes, unlocks };
}

export async function renameSection(id, name) {
  const sectionId = Number(id);
  const next = String(name || "").replace(/\s+/g, " ").trim().slice(0, 40);
  if (![1, 2, 3].includes(sectionId)) {
    throw Object.assign(new Error("Unknown section"), { status: 400 });
  }
  if (!next) throw Object.assign(new Error("Section name cannot be empty"), { status: 400 });
  await sql("UPDATE sections SET name = $2 WHERE id = $1", [sectionId, next]);
  return (await sql("SELECT id, name FROM sections WHERE id = $1", [sectionId]))[0];
}

export async function setWeekQuiz(weekNumber, quizId) {
  const week = Number(weekNumber);
  if (!(week >= 1 && week <= 12)) {
    throw Object.assign(new Error("Week must be 1–12"), { status: 400 });
  }
  if (!quizId) {
    await sql("DELETE FROM week_quizzes WHERE week_number = $1", [week]);
    return { week_number: week, quiz_id: null };
  }
  await sql(
    `INSERT INTO week_quizzes (week_number, quiz_id) VALUES ($1,$2)
     ON CONFLICT (week_number) DO UPDATE SET quiz_id = EXCLUDED.quiz_id`,
    [week, quizId],
  );
  return { week_number: week, quiz_id: quizId };
}

export async function setSelfStudyUnlock({ sectionId, weekNumber, quizId, unlocked }) {
  const section = Number(sectionId);
  const week = Number(weekNumber);
  if (![1, 2, 3].includes(section) || !(week >= 1 && week <= 12) || !quizId) {
    throw Object.assign(new Error("Section, week, and quiz are required"), { status: 400 });
  }
  await sql(
    `INSERT INTO self_study_unlocks (section_id, week_number, quiz_id, unlocked, unlocked_at)
     VALUES ($1,$2,$3,$4,now())
     ON CONFLICT (section_id, week_number, quiz_id)
     DO UPDATE SET unlocked = EXCLUDED.unlocked, unlocked_at = now()`,
    [section, week, quizId, !!unlocked],
  );
  return { sectionId: section, weekNumber: week, quizId, unlocked: !!unlocked };
}

export async function publicSelfStudy() {
  return sql(
    `SELECT u.section_id, s.name AS section_name, u.week_number, u.quiz_id, q.title
     FROM self_study_unlocks u
     JOIN sections s ON s.id = u.section_id
     LEFT JOIN quizzes q ON q.id = u.quiz_id
     WHERE u.unlocked = true
     ORDER BY u.section_id, u.week_number`,
  );
}

const PUBLIC_PRACTICE = new Set([
  "lecture-review-1",
  "lecture-review-3",
  "lecture-review-3-mc",
]);

export async function isSelfStudyUnlocked(quizId, sectionId, weekNumber) {
  if (sectionId && weekNumber) {
    const rows = await sql(
      `SELECT unlocked FROM self_study_unlocks
       WHERE quiz_id = $1 AND section_id = $2 AND week_number = $3`,
      [quizId, Number(sectionId), Number(weekNumber)],
    );
    return !!rows[0]?.unlocked;
  }
  const rows = await sql(
    `SELECT 1 FROM self_study_unlocks WHERE quiz_id = $1 AND unlocked = true LIMIT 1`,
    [quizId],
  );
  return rows.length > 0;
}

export async function canAccessSelfStudyQuiz(quizId, sectionId, weekNumber) {
  if (!quizId) return false;
  if (sectionId && weekNumber) {
    return isSelfStudyUnlocked(quizId, sectionId, weekNumber);
  }
  const locked = await sql(
    `SELECT 1 FROM self_study_unlocks WHERE quiz_id = $1 AND unlocked = false LIMIT 1`,
    [quizId],
  );
  const opened = await sql(
    `SELECT 1 FROM self_study_unlocks WHERE quiz_id = $1 AND unlocked = true LIMIT 1`,
    [quizId],
  );
  if (locked.length && !opened.length) return false;
  if (PUBLIC_PRACTICE.has(quizId)) return true;
  return opened.length > 0;
}

async function scorebookRows(sectionId) {
  const params = [];
  let where = "";
  if (sectionId && sectionId !== "all") {
    params.push(Number(sectionId));
    where = "WHERE st.section_id = $1";
  }
  const students = await sql(
    `SELECT st.id, st.display_name, st.section_id, sec.name AS section_name
     FROM students st
     JOIN sections sec ON sec.id = st.section_id
     ${where}
     ORDER BY sec.sort_order, st.display_name`,
    params,
  );
  const records = await sql(
    `SELECT student_id, week_number, attended, score FROM weekly_records`,
  );
  const byStudent = new Map();
  for (const rec of records) {
    if (!byStudent.has(rec.student_id)) byStudent.set(rec.student_id, {});
    byStudent.get(rec.student_id)[rec.week_number] = rec;
  }
  return students.map((st) => {
    const weeks = {};
    let attendedCount = 0;
    let total = 0;
    for (let w = 1; w <= 12; w++) {
      const rec = byStudent.get(st.id)?.[w];
      const attended = !!rec?.attended;
      const score = rec ? Number(rec.score) || 0 : null;
      weeks[w] = { attended, score };
      if (attended) attendedCount += 1;
      if (score != null) total += score;
    }
    return {
      studentId: st.id,
      name: st.display_name,
      sectionId: st.section_id,
      sectionName: st.section_name,
      weeks,
      attendedCount,
      total,
    };
  });
}

export async function scorebook(sectionId) {
  const sections = await sql("SELECT id, name FROM sections ORDER BY sort_order, id");
  const rows = await scorebookRows(sectionId);
  return { sections, rows, sectionId: sectionId || "all" };
}

export async function scorebookCsv(sectionId) {
  const data = await scorebook(sectionId);
  const header = ["Section", "Student"];
  for (let w = 1; w <= 12; w++) {
    header.push("Week " + w + " Attendance");
    header.push("Week " + w + " Score");
  }
  header.push("Weeks Attended", "Total Score");
  const lines = [header.map(csvEscape).join(",")];
  for (const row of data.rows) {
    const cols = [row.sectionName, row.name];
    for (let w = 1; w <= 12; w++) {
      const cell = row.weeks[w];
      cols.push(cell.attended ? "Present" : "");
      cols.push(cell.score == null ? "" : String(cell.score));
    }
    cols.push(String(row.attendedCount), String(row.total));
    lines.push(cols.map(csvEscape).join(","));
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "./db.js";
import "./names.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const QUIZ_DIR = path.join(ROOT, "quiz", "quizzes");
const ID_RE = /^[a-zA-Z0-9._-]{1,80}$/;

export function quizFilePath(id) {
  if (!ID_RE.test(id)) return null;
  return path.join(QUIZ_DIR, id + ".json");
}

export async function loadQuiz(id) {
  const file = quizFilePath(id);
  if (!file) throw Object.assign(new Error("Invalid quiz id"), { status: 400 });
  const raw = await readFile(file, "utf8").catch(() => null);
  if (!raw) throw Object.assign(new Error("Quiz not found: " + id), { status: 404 });
  return JSON.parse(raw);
}

export async function listQuizFiles() {
  const files = (await readdir(QUIZ_DIR).catch(() => [])).filter((f) => f.endsWith(".json"));
  const out = [];
  for (const filename of files) {
    const id = filename.replace(/\.json$/, "");
    if (!ID_RE.test(id)) continue;
    try {
      const data = JSON.parse(await readFile(path.join(QUIZ_DIR, filename), "utf8"));
      out.push({
        id,
        title: data.title || id,
        filename,
        questionCount: Array.isArray(data.questions) ? data.questions.length : 0,
      });
    } catch {
      /* skip unreadable quiz files */
    }
  }
  out.sort((a, b) => a.title.localeCompare(b.title));
  return out;
}

const GRADE_KEYS = ["accepted", "correct", "modelAnswer", "revealNote", "aliases", "optionAliases"];

function stripQuestion(q, includeGrade) {
  if (!q || includeGrade) return q;
  const out = { ...q };
  for (const key of GRADE_KEYS) delete out[key];
  if (Array.isArray(out.options)) {
    out.options = out.options.map((opt) => {
      if (opt && typeof opt === "object") {
        const copy = { ...opt };
        delete copy.aliases;
        return copy;
      }
      return opt;
    });
  }
  return out;
}

export function sanitizeQuizForPlayer(quiz, meta = {}) {
  const revealAll = !!(meta.review || meta.ended);
  const current = Number(meta.currentQ) || 0;
  const questions = (quiz.questions || []).map((q, i) => {
    const includeGrade = revealAll || (!!meta.revealed && i <= current);
    return stripQuestion(q, includeGrade);
  });
  return { ...quiz, questions };
}

export function sanitizeQuizForSelfStudy(quiz) {
  return sanitizeQuizForPlayer(quiz, {});
}

export function gradeSelfStudyAnswer(quiz, index, payload = {}) {
  const N = globalThis.QuizNormalize;
  const q = quiz?.questions?.[index];
  if (!q) {
    const err = new Error("Question not found");
    err.status = 400;
    throw err;
  }
  const k = N.questionKind(q);
  const note = q.revealNote || "";
  if (k === "hardModeGate") {
    return { kind: k, skip: true };
  }
  if (k === "mc") {
    let g;
    let yourText;
    let sel;
    if (payload.hardMode) {
      const raw = String(payload.raw || "").trim();
      if (!raw) {
        const err = new Error("Type at least one answer.");
        err.status = 400;
        throw err;
      }
      g = N.gradeHardModeMc(raw, q);
      sel = g.mapped?.matched || [];
      yourText = raw;
    } else {
      sel = N.sortedUniqueNums(payload.choices || N.indicesFromChoiceStr(payload.choiceStr));
      if (!sel.length) {
        const err = new Error("Choose at least one option.");
        err.status = 400;
        throw err;
      }
      g = N.gradeMc(sel, q.correct || [], !!q.multi);
      yourText = sel.map((ix) => (q.options || [])[ix] || String(ix)).join(", ");
    }
    return {
      kind: k,
      exact: !!g.exact,
      partial: !!g.partial,
      correct: g.correct || q.correct || [],
      selected: sel,
      yourText,
      revealNote: note,
      options: q.options || [],
    };
  }
  if (k === "cloud" || k === "open") {
    const raw = String(payload.raw || "").trim();
    if (!raw) {
      const err = new Error(k === "cloud" ? "Add at least one word." : "Type an answer first.");
      err.status = 400;
      throw err;
    }
    return {
      kind: k,
      yourText: raw,
      modelAnswer: q.modelAnswer || "",
      revealNote: note,
    };
  }
  const raw = String(payload.raw || "").trim();
  if (!raw) {
    const err = new Error("Type an answer first.");
    err.status = 400;
    throw err;
  }
  const m = N.matchesAccepted(raw, q.accepted || []);
  return {
    kind: "short",
    ok: !!m.ok,
    matched: m.matched,
    accepted: q.accepted || [],
    yourText: raw,
    revealNote: note,
  };
}

export async function syncQuizCatalog() {
  const files = await listQuizFiles();
  for (const q of files) {
    await sql(
      `INSERT INTO quizzes (id, title, filename) VALUES ($1, $2, $3)
       ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, filename = EXCLUDED.filename`,
      [q.id, q.title, q.filename],
    );
  }
  return files;
}

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "./db.js";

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

import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "./lib/db.js";
import {
  checkHostSecret,
  clearHostCookie,
  actionRateOk,
  clientIp,
  CORS_ALLOW_HEADERS,
  CORS_ALLOW_METHODS,
  corsHeaders,
  csrfOk,
  hostAuthenticated,
  hostSecretConfigured,
  issueHostSession,
  loginRateOk,
  originAllowed,
} from "./lib/auth.js";
import {
  gradeSelfStudyAnswer,
  listQuizFiles,
  loadQuiz,
  sanitizeQuizForSelfStudy,
  syncQuizCatalog,
} from "./lib/quizzes.js";
import {
  createSession,
  endSession,
  hostState,
  joinSession,
  patchSession,
  playQuiz,
  playState,
  publicRoom,
  submitAnswer,
} from "./lib/live.js";
import {
  catalog,
  canAccessSelfStudyQuiz,
  isSelfStudyUnlocked,
  publicSelfStudy,
  renameSection,
  scorebook,
  scorebookCsv,
  setSelfStudyUnlock,
  setWeekQuiz,
} from "./lib/scorebook.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const HEALTH = { ok: true, service: "amne151-sphinx-api" };

function testStaticEnabled() {
  return process.env.NODE_ENV === "test" && process.env.SPHINX_TEST_STATIC === "1";
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ics": "text/calendar; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

const BLOCKED_PREFIXES = [
  "/.git",
  "/.pglite",
  "/node_modules",
  "/lib/",
  "/migrations/",
  "/scripts/",
  "/quiz/tests/",
  "/package.json",
  "/package-lock.json",
  "/server.js",
  "/cursor-app.json",
  "/quiz/quizzes/",
];

function send(res, status, body, headers = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body ?? "", "utf8");
  res.writeHead(status, {
    "content-length": payload.length,
    ...(res.corsHeaders || {}),
    ...headers,
  });
  res.end(payload);
}

function json(res, status, data, extra = {}) {
  send(res, status, JSON.stringify(data), {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "private, no-store",
    ...extra,
  });
}

function handlePreflight(req, res) {
  const origin = String(req.headers.origin || "").trim();
  if (!originAllowed(origin)) {
    return json(res, 403, { error: "Forbidden" });
  }
  send(res, 204, "", {
    ...corsHeaders(req),
    "Access-Control-Allow-Methods": CORS_ALLOW_METHODS,
    "Access-Control-Allow-Headers": CORS_ALLOW_HEADERS,
    "Access-Control-Max-Age": "600",
  });
}

function readBody(req, limit = 32_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error("Request too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error("Invalid JSON"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function safePath(urlPath) {
  const decoded = decodeURIComponent(urlPath.split("?")[0]);
  const normalized = path.posix.normalize(decoded).replace(/^(\.\.(\/|\\|$))+/, "");
  if (normalized.includes("\0")) return null;
  return normalized;
}

function blocked(urlPath) {
  const p = urlPath.toLowerCase();
  return BLOCKED_PREFIXES.some((prefix) => p === prefix || p.startsWith(prefix));
}

async function serveStatic(req, res, urlPath) {
  let rel = safePath(urlPath);
  if (!rel) return send(res, 400, "Bad path");
  if (rel === "/") rel = "/index.html";
  if (blocked(rel)) return send(res, 404, "Not found");
  const file = path.join(ROOT, rel);
  if (!file.startsWith(ROOT)) return send(res, 404, "Not found");
  try {
    const st = await stat(file);
    if (st.isDirectory()) {
      return serveStatic(req, res, rel.replace(/\/?$/, "/index.html"));
    }
    const ext = path.extname(file).toLowerCase();
    const body = await readFile(file);
    send(res, 200, body, {
      "content-type": MIME[ext] || "application/octet-stream",
      "cache-control": ext === ".html" || ext === ".json" ? "no-store" : "public, max-age=60",
    });
  } catch {
    send(res, 404, "Not found");
  }
}

async function requireHost(req, res) {
  if (!(await hostAuthenticated(req))) {
    json(res, 401, { error: "Presenter sign-in required" });
    return false;
  }
  return true;
}

function playerTokenFrom(req) {
  return String(req.headers["x-player-token"] || "").trim();
}

function requireCsrf(req, res) {
  if (req.method === "GET" || req.method === "HEAD") return true;
  if (!csrfOk(req)) {
    json(res, 403, { error: "Forbidden" });
    return false;
  }
  return true;
}

async function handleApi(req, res, url) {
  const { pathname, searchParams } = url;
  const method = req.method || "GET";

  if (pathname === "/api/health" && method === "GET") {
    await sql("SELECT 1 AS ok");
    return json(res, 200, { ok: true });
  }

  if (pathname === "/api/host/login" && method === "POST") {
    if (!requireCsrf(req, res)) return;
    if (!loginRateOk(clientIp(req))) return json(res, 429, { error: "Too many attempts. Wait and try again." });
    if (!hostSecretConfigured()) return json(res, 503, { error: "Presenter secret is not configured yet." });
    const body = await readBody(req);
    if (!checkHostSecret(body.secret)) return json(res, 401, { error: "That presenter secret did not match." });
    const session = await issueHostSession();
    return json(res, 200, { ok: true, token: session.token }, { "set-cookie": session.cookie });
  }

  if (pathname === "/api/host/logout" && method === "POST") {
    if (!requireCsrf(req, res)) return;
    return json(res, 200, { ok: true }, { "set-cookie": clearHostCookie() });
  }

  if (pathname === "/api/host/me" && method === "GET") {
    const ok = await hostAuthenticated(req);
    return json(res, 200, { ok, configured: hostSecretConfigured() });
  }

  if (pathname === "/api/self-study" && method === "GET") {
    return json(res, 200, { unlocks: await publicSelfStudy() });
  }

  if (pathname === "/api/self-study/check" && method === "GET") {
    const quizId = searchParams.get("quiz") || "";
    const sectionId = searchParams.get("section");
    const week = searchParams.get("week");
    const weekly = searchParams.get("weekly") === "1";
    if (!weekly) return json(res, 200, { allowed: true, gated: false });
    const allowed = await isSelfStudyUnlocked(quizId, sectionId, week);
    return json(res, 200, { allowed, gated: true });
  }

  const publicQuizMatch = pathname.match(/^\/api\/quizzes\/([a-zA-Z0-9._-]{1,80})$/);
  if (publicQuizMatch && method === "GET") {
    return json(res, 200, sanitizeQuizForSelfStudy(await loadQuiz(publicQuizMatch[1])));
  }

  if (pathname === "/api/self-study/quiz" && method === "GET") {
    const quizId = searchParams.get("quiz") || "";
    const sectionId = searchParams.get("section");
    const week = searchParams.get("week");
    const allowed = await canAccessSelfStudyQuiz(quizId, sectionId, week);
    if (!allowed) return json(res, 403, { error: "This week’s self-study is locked until the live session ends or your presenter unlocks it." });
    return json(res, 200, sanitizeQuizForSelfStudy(await loadQuiz(quizId)));
  }

  if (pathname === "/api/self-study/grade" && method === "POST") {
    if (!requireCsrf(req, res)) return;
    if (!actionRateOk(clientIp(req), "grade", 120)) return json(res, 429, { error: "Too many practice checks. Wait a moment and try again." });
    const body = await readBody(req);
    const quizId = String(body.quizId || "");
    const allowed = await canAccessSelfStudyQuiz(quizId, body.section, body.week);
    if (!allowed) return json(res, 403, { error: "This week’s self-study is locked until the live session ends or your presenter unlocks it." });
    const quiz = await loadQuiz(quizId);
    return json(res, 200, gradeSelfStudyAnswer(quiz, Number(body.index), body.answer || {}));
  }

  const roomMatch = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{4})$/);
  if (roomMatch && method === "GET") {
    return json(res, 200, await publicRoom(roomMatch[1]));
  }

  const joinMatch = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{4})\/join$/);
  if (joinMatch && method === "POST") {
    if (!requireCsrf(req, res)) return;
    if (!actionRateOk(clientIp(req), "join", 60)) return json(res, 429, { error: "Too many join attempts. Wait a moment and try again." });
    const body = await readBody(req);
    const joined = await joinSession(joinMatch[1], body);
    const state = await playState(joinMatch[1], joined.playerToken);
    return json(res, 200, { ...joined, state });
  }

  const playMatch = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{4})\/play$/);
  if (playMatch && method === "GET") {
    return json(res, 200, await playState(playMatch[1], playerTokenFrom(req)));
  }

  const roomQuizMatch = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{4})\/quiz$/);
  if (roomQuizMatch && method === "GET") {
    return json(res, 200, await playQuiz(roomQuizMatch[1], playerTokenFrom(req)));
  }

  const answerMatch = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{4})\/answer$/);
  if (answerMatch && method === "POST") {
    if (!requireCsrf(req, res)) return;
    if (!actionRateOk(clientIp(req), "answer", 200)) return json(res, 429, { error: "Too many answers. Wait a moment and try again." });
    const body = await readBody(req);
    const token = playerTokenFrom(req) || String(body.playerToken || "");
    return json(res, 200, await submitAnswer(answerMatch[1], token, body.payload || body));
  }

  if (pathname.startsWith("/api/host/")) {
    if (!(await requireHost(req, res))) return;
    if (!requireCsrf(req, res)) return;

    if (pathname === "/api/host/catalog" && method === "GET") {
      const quizzes = await listQuizFiles();
      return json(res, 200, { ...(await catalog()), quizzes });
    }

    const renameMatch = pathname.match(/^\/api\/host\/sections\/([123])$/);
    if (renameMatch && method === "POST") {
      const body = await readBody(req);
      return json(res, 200, await renameSection(renameMatch[1], body.name));
    }

    const weekMatch = pathname.match(/^\/api\/host\/weeks\/(\d+)$/);
    if (weekMatch && method === "POST") {
      const body = await readBody(req);
      if (body.quizId) await loadQuiz(body.quizId);
      return json(res, 200, await setWeekQuiz(weekMatch[1], body.quizId || null));
    }

    if (pathname === "/api/host/self-study" && method === "POST") {
      const body = await readBody(req);
      return json(res, 200, await setSelfStudyUnlock(body));
    }

    if (pathname === "/api/host/sessions" && method === "POST") {
      const body = await readBody(req);
      return json(res, 200, await createSession(body));
    }

    const hostStateMatch = pathname.match(/^\/api\/host\/sessions\/([A-Za-z0-9]{4})$/);
    if (hostStateMatch && method === "GET") {
      const roomToken = String(req.headers["x-sphinx-room-token"] || "");
      return json(res, 200, await hostState(hostStateMatch[1], roomToken));
    }

    const patchMatch = pathname.match(/^\/api\/host\/sessions\/([A-Za-z0-9]{4})\/meta$/);
    if (patchMatch && method === "POST") {
      const body = await readBody(req);
      return json(res, 200, await patchSession(patchMatch[1], body.hostToken, body.patch || body));
    }

    const endMatch = pathname.match(/^\/api\/host\/sessions\/([A-Za-z0-9]{4})\/end$/);
    if (endMatch && method === "POST") {
      const body = await readBody(req);
      return json(res, 200, await endSession(endMatch[1], body.hostToken));
    }

    if (pathname === "/api/host/scorebook" && method === "GET") {
      return json(res, 200, await scorebook(searchParams.get("section") || "all"));
    }

    if (pathname === "/api/host/scorebook.csv" && method === "GET") {
      const section = searchParams.get("section") || "all";
      const csv = await scorebookCsv(section);
      const label = section === "all" ? "all-sections" : "section-" + section;
      return send(res, 200, csv, {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="amne151-scorebook-${label}.csv"`,
        "cache-control": "private, no-store",
      });
    }
  }

  if (pathname.startsWith("/api/")) return json(res, 404, { error: "Not found" });
  return false;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const method = req.method || "GET";
    if (url.pathname.startsWith("/api/")) {
      res.corsHeaders = corsHeaders(req);
      if (method === "OPTIONS") {
        handlePreflight(req, res);
        return;
      }
      const handled = await handleApi(req, res, url);
      if (handled === false) json(res, 404, { error: "Not found" });
      return;
    }
    if ((url.pathname === "/" || url.pathname === "/health") && (method === "GET" || method === "HEAD")) {
      res.corsHeaders = corsHeaders(req);
      return json(res, 200, HEALTH);
    }
    if (testStaticEnabled()) {
      await serveStatic(req, res, url.pathname);
      return;
    }
    json(res, 404, { error: "Not found" });
  } catch (error) {
    const status = error.status || 500;
    if (!res.headersSent) {
      json(res, status, { error: error.message || "Server error" });
    }
  }
});

await sql("SELECT 1");
await syncQuizCatalog();

server.listen(PORT, "0.0.0.0", () => {
  console.log("AMNE 151 Sphinx API listening on http://127.0.0.1:" + PORT);
});

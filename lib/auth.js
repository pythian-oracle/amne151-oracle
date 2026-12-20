import crypto from "node:crypto";
import { sql } from "./db.js";

const COOKIE = "sphinx_host";
const MAX_AGE_SEC = 12 * 60 * 60;
const loginAttempts = new Map();

const ALLOWED_ORIGINS = new Set([
  "https://pythian-oracle.github.io",
  "https://amne-oracle.apps.grok.bot",
  "http://127.0.0.1:3000",
  "http://localhost:3000",
]);

export const CORS_ALLOW_METHODS = "GET, POST, PATCH, OPTIONS";
export const CORS_ALLOW_HEADERS =
  "Content-Type, Authorization, X-Sphinx-Request, X-Sphinx-Host, X-Sphinx-Room-Token, X-Player-Token";

function published() {
  return (process.env.CURSOR_APP_ID?.trim() ?? "") !== "";
}

export function hostSecretConfigured() {
  return Boolean(process.env.SPHINX_HOST_SECRET?.trim()) || !published();
}

function hostSecret() {
  const fromEnv = process.env.SPHINX_HOST_SECRET?.trim() ?? "";
  if (fromEnv) return fromEnv;
  if (published()) return "";
  if (!globalThis.__sphinxLocalHostSecret) {
    globalThis.__sphinxLocalHostSecret = crypto.randomBytes(18).toString("base64url");
    console.log("Local presenter secret (this machine only): " + globalThis.__sphinxLocalHostSecret);
  }
  return globalThis.__sphinxLocalHostSecret;
}

async function cookieKey() {
  const rows = await sql("SELECT value FROM app_kv WHERE name = $1", ["host_cookie_hmac"]);
  if (rows[0]?.value) return rows[0].value;
  const value = crypto.randomBytes(32).toString("hex");
  await sql(
    "INSERT INTO app_kv (name, value) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING",
    ["host_cookie_hmac", value],
  );
  const again = await sql("SELECT value FROM app_kv WHERE name = $1", ["host_cookie_hmac"]);
  return again[0].value;
}

function hmac(key, payload) {
  return crypto.createHmac("sha256", key).update(payload).digest("base64url");
}

function timingSafeEqual(a, b) {
  const aa = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (aa.length !== bb.length) {
    crypto.timingSafeEqual(aa, aa);
    return false;
  }
  return crypto.timingSafeEqual(aa, bb);
}

export function parseCookies(header) {
  const out = {};
  String(header || "")
    .split(";")
    .forEach((part) => {
      const i = part.indexOf("=");
      if (i === -1) return;
      const k = part.slice(0, i).trim();
      const v = part.slice(i + 1).trim();
      if (k) out[k] = decodeURIComponent(v);
    });
  return out;
}

export async function issueHostSession() {
  const key = await cookieKey();
  const exp = String(Date.now() + MAX_AGE_SEC * 1000);
  const token = exp + "." + hmac(key, exp);
  const secure = published() ? "; Secure" : "";
  const cookie = `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${MAX_AGE_SEC}${secure}`;
  return { token, cookie };
}

export async function issueHostCookie() {
  return (await issueHostSession()).cookie;
}

export function clearHostCookie() {
  const secure = published() ? "; Secure" : "";
  return `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`;
}

async function hostTokenValid(raw) {
  if (!raw) return false;
  const dot = raw.lastIndexOf(".");
  if (dot < 1) return false;
  const exp = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  if (!/^\d+$/.test(exp) || Number(exp) < Date.now()) return false;
  const key = await cookieKey();
  return timingSafeEqual(sig, hmac(key, exp));
}

function bearerToken(req) {
  const auth = String(req.headers.authorization || "").trim();
  const match = auth.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : "";
}

export async function hostAuthenticated(req) {
  const headerSecret = String(req.headers["x-sphinx-host"] || "").trim();
  const expected = hostSecret();
  if (headerSecret && expected && timingSafeEqual(headerSecret, expected)) return true;

  if (await hostTokenValid(bearerToken(req))) return true;

  const cookies = parseCookies(req.headers.cookie);
  return hostTokenValid(cookies[COOKIE]);
}

export function checkHostSecret(candidate) {
  const expected = hostSecret();
  if (!expected) return false;
  return timingSafeEqual(String(candidate || ""), expected);
}

function originLooksHttp(origin) {
  try {
    const url = new URL(String(origin));
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function localDevOrigin(origin) {
  try {
    const url = new URL(String(origin));
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      (url.hostname === "127.0.0.1" || url.hostname === "localhost")
    );
  } catch {
    return false;
  }
}

export function originAllowed(origin) {
  const value = String(origin || "").trim();
  if (!value || value === "null" || !originLooksHttp(value)) return false;
  if (ALLOWED_ORIGINS.has(value)) return true;
  // Local preview and automated tests bind ports other than 3000.
  return localDevOrigin(value);
}

export function corsHeaders(req) {
  const headers = { Vary: "Origin" };
  const origin = String(req.headers.origin || "").trim();
  if (originAllowed(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

export function csrfOk(req) {
  const headerSecret = String(req.headers["x-sphinx-host"] || "").trim();
  if (headerSecret) return true;
  const marker = String(req.headers["x-sphinx-request"] || "").trim();
  if (marker !== "1") return false;
  const origin = String(req.headers.origin || "").trim();
  if (origin) return originAllowed(origin);
  const sfs = String(req.headers["sec-fetch-site"] || "").toLowerCase();
  if (sfs === "same-origin" || sfs === "none") return true;
  return false;
}

const actionAttempts = new Map();

export function actionRateOk(ip, action, limit, windowMs = 60_000) {
  const now = Date.now();
  const key = action + ":" + ip;
  const rec = actionAttempts.get(key) || { n: 0, t: now };
  if (now - rec.t > windowMs) {
    rec.n = 0;
    rec.t = now;
  }
  rec.n += 1;
  actionAttempts.set(key, rec);
  return rec.n <= limit;
}

export function loginRateOk(ip) {
  const now = Date.now();
  const rec = loginAttempts.get(ip) || { n: 0, t: now };
  if (now - rec.t > 15 * 60 * 1000) {
    rec.n = 0;
    rec.t = now;
  }
  rec.n += 1;
  loginAttempts.set(ip, rec);
  return rec.n <= 20;
}

function normalizeIp(value) {
  return String(value || "")
    .trim()
    .replace(/^::ffff:/i, "");
}

function isTrustedProxyHop(remote) {
  const ip = normalizeIp(remote);
  if (!ip) return false;
  if (ip === "127.0.0.1" || ip === "::1" || ip === "localhost") return true;
  if (/^10\./.test(ip) || /^192\.168\./.test(ip) || /^169\.254\./.test(ip)) return true;
  const m = ip.match(/^172\.(\d+)\./);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  return ip.startsWith("fc") || ip.startsWith("fd") || ip.startsWith("fe80:");
}

export function clientIp(req) {
  const remote = normalizeIp(req.socket?.remoteAddress || "");
  // Direct clients can forge X-Forwarded-For / X-Real-IP. Trust only the
  // rightmost hop appended by the immediate proxy in front of this process.
  if (published() && isTrustedProxyHop(remote)) {
    const hops = String(req.headers["x-forwarded-for"] || "")
      .split(",")
      .map((part) => normalizeIp(part))
      .filter(Boolean);
    if (hops.length) return hops[hops.length - 1];
  }
  return remote || "local";
}

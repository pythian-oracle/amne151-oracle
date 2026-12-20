import "../quiz/normalize.js";

const N = globalThis.QuizNormalize;

export function sanitizeRealName(raw) {
  if (N && typeof N.sanitizeRealName === "function") return N.sanitizeRealName(raw);
  return String(raw || "").replace(/\s+/g, " ").trim().slice(0, 80);
}

export function realNameKey(raw) {
  if (N && typeof N.realNameKey === "function") return N.realNameKey(raw);
  return sanitizeRealName(raw).toLowerCase();
}

export function quizNormalize() {
  return globalThis.QuizNormalize;
}

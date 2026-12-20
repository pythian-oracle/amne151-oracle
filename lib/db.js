import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const databaseUrl = process.env.DATABASE_URL?.trim() ?? "";
const published = (process.env.CURSOR_APP_ID?.trim() ?? "") !== "";
const cache = globalThis;

let pgliteQueue = Promise.resolve();

function enqueuePglite(fn) {
  const run = pgliteQueue.then(fn, fn);
  pgliteQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export async function sql(text, params = []) {
  if (databaseUrl !== "") {
    cache.dbPool ??= new pg.Pool({ connectionString: databaseUrl, max: 5 });
    return (await cache.dbPool.query(text, params)).rows;
  }
  const building =
    process.env.npm_lifecycle_event === "build" ||
    process.env.NEXT_PHASE === "phase-production-build";
  if (published && !building) {
    throw new Error("DATABASE_URL is not set: declare the database in cursor-app.json and publish again");
  }
  cache.dbLocal ??= startLocal().catch((error) => {
    cache.dbLocal = undefined;
    throw error;
  });
  const db = await cache.dbLocal;
  return enqueuePglite(async () => (await db.query(text, params)).rows);
}

export async function withTransaction(fn) {
  if (databaseUrl !== "") {
    cache.dbPool ??= new pg.Pool({ connectionString: databaseUrl, max: 5 });
    const client = await cache.dbPool.connect();
    try {
      await client.query("BEGIN");
      const txSql = async (text, params = []) => (await client.query(text, params)).rows;
      const result = await fn(txSql);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
  cache.dbLocal ??= startLocal().catch((error) => {
    cache.dbLocal = undefined;
    throw error;
  });
  const db = await cache.dbLocal;
  return enqueuePglite(async () => {
    await db.exec("BEGIN");
    try {
      const txSql = async (text, params = []) => (await db.query(text, params)).rows;
      const result = await fn(txSql);
      await db.exec("COMMIT");
      return result;
    } catch (error) {
      await db.exec("ROLLBACK").catch(() => undefined);
      throw error;
    }
  });
}

async function startLocal() {
  const dataDir = process.env.PGLITE_DATA_DIR?.trim()
    || (process.env.NODE_ENV === "production" ? undefined : path.join(ROOT, ".pglite"));
  const db = new PGlite(dataDir);
  try {
    await db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY)");
    const done = new Set(
      (await db.query("SELECT name FROM schema_migrations")).rows.map((r) => r.name),
    );
    const files = (await readdir(path.join(ROOT, "migrations")).catch(() => []))
      .filter((f) => f.endsWith(".sql"))
      .sort();
    for (const file of files.filter((f) => !done.has(f))) {
      const migration = await readFile(path.join(ROOT, "migrations", file), "utf8");
      await db.transaction(async (tx) => {
        await tx.exec(migration);
        await tx.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
      });
    }
    return db;
  } catch (error) {
    await db.close().catch(() => undefined);
    throw error;
  }
}

export async function closeDb() {
  if (cache.dbPool) {
    await cache.dbPool.end().catch(() => undefined);
    cache.dbPool = undefined;
  }
  if (cache.dbLocal) {
    const db = await cache.dbLocal.catch(() => null);
    cache.dbLocal = undefined;
    if (db) await db.close().catch(() => undefined);
  }
}

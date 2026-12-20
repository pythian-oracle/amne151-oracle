import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..', '..');
export const HOST_SECRET = 'test-host-secret';

export async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch {
    try {
      return await import(pathToFileURL('/tmp/node_modules/playwright/index.mjs').href);
    } catch {
      return createRequire(path.join(ROOT, 'package.json'))('playwright');
    }
  }
}

export async function startServer(port, { serveStatic = true } = {}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'sphinx-pglite-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      SPHINX_HOST_SECRET: HOST_SECRET,
      PGLITE_DATA_DIR: dataDir,
      NODE_ENV: serveStatic ? 'test' : 'production',
      SPHINX_TEST_STATIC: serveStatic ? '1' : '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let buf = '';
  child.stdout.on('data', (d) => { buf += d.toString(); });
  child.stderr.on('data', (d) => { buf += d.toString(); });
  const t0 = Date.now();
  while (Date.now() - t0 < 15000) {
    try {
      const r = await fetch('http://127.0.0.1:' + port + '/api/health');
      if (r.ok) {
        return {
          port,
          base: 'http://127.0.0.1:' + port,
          dataDir,
          async stop() {
            child.kill('SIGTERM');
            await sleep(200);
            await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
          },
        };
      }
    } catch {
      /* wait */
    }
    await sleep(150);
  }
  child.kill('SIGTERM');
  throw new Error('Server failed to start:\n' + buf);
}

export async function api(base, pathname, opts = {}) {
  const headers = Object.assign({
    origin: base,
    'content-type': 'application/json',
    'x-sphinx-request': '1',
  }, opts.headers || {});
  const res = await fetch(base + pathname, {
    method: opts.method || 'GET',
    headers,
    body: opts.body != null ? JSON.stringify(opts.body) : undefined,
  });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  return { res, data, status: res.status };
}

export async function hostLogin(base) {
  const { res, data } = await api(base, '/api/host/login', {
    method: 'POST',
    body: { secret: HOST_SECRET },
  });
  if (!res.ok) throw new Error('host login failed: ' + JSON.stringify(data));
  const cookie = res.headers.getSetCookie?.() || [];
  const raw = cookie[0] || res.headers.get('set-cookie') || '';
  return raw.split(';')[0];
}

export function hostHeaders(cookie) {
  return { cookie, 'x-sphinx-host': HOST_SECRET };
}

export async function loginHostPage(page, base) {
  await page.goto(base + '/quiz/host.html', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#secretInput, #startRoomBtn', { timeout: 10000 });
  if (await page.$('#secretInput')) {
    await page.fill('#secretInput', HOST_SECRET);
    await page.click('#loginBtn');
    await page.waitForSelector('#startRoomBtn', { timeout: 10000 });
  }
}

export async function openRoom(page, { section = '1', week = '9', quiz = 'lecture-review-1' } = {}) {
  await page.waitForSelector('#sectionSelect');
  await page.selectOption('#sectionSelect', String(section));
  await page.selectOption('#weekSelect', String(week));
  await page.selectOption('#quizSelect', quiz);
  await page.click('#startRoomBtn');
  await page.waitForSelector('#live:not(.hidden)', { timeout: 10000 });
  await page.waitForFunction(() => {
    const p = document.getElementById('prompt');
    return p && p.textContent && p.textContent !== 'Loading…';
  }, { timeout: 10000 });
}

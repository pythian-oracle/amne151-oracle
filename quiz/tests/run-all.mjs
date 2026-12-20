import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const files = [
  'test-normalize.mjs',
  'test-self.mjs',
  'test-api.mjs',
  'test-pages.mjs',
  'test-api-only.mjs',
  'test-security.mjs',
  'test-live.mjs',
  'test-hardmode-live.mjs',
  'test-wordcloud.mjs',
  'test-answers-rules.mjs',
];

for (const file of files) {
  console.log('\n=== ' + file + ' ===');
  const code = await new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(dir, file)], { stdio: 'inherit' });
    child.on('exit', (c) => resolve(c ?? 1));
  });
  if (code !== 0) {
    console.error(file + ' failed');
    process.exit(code);
  }
}
console.log('\nALL_TESTS_PASS');

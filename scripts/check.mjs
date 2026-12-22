// Runs every check of the repository: `pnpm check`.
// The build, types, lint and translations run side by side. The tests follow on their own,
// because some of them wait for database locks and could time out on a busy computer.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const turbo = 'node_modules/turbo/bin/turbo';

/** The local development server with a test database name, unless DATABASE_URL is already set. */
function testDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const file = `${root}apps/api/.env`;
  const value = existsSync(file) && /^DATABASE_URL=["']?([^"'\r\n]+)/m.exec(readFileSync(file, 'utf8'))?.[1];
  if (!value) return undefined;
  const url = new URL(value);
  url.pathname = '/social_organizer_test'; // The suites refuse any server that is not local.
  return url.href;
}

function run(name, args, env = {}) {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: root, env: { ...process.env, ...env } });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('error', (error) => { output += error.message; });
    child.on('close', (code) => {
      const ok = code === 0;
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
      if (!ok) console.log(output);
      resolve(ok);
    });
  });
}

// Errors only, with a cache of its own: a shared one would hide the warnings from `pnpm lint`.
const lint = ['.', '--quiet', '--cache', '--cache-strategy', 'content', '--cache-location', 'node_modules/.cache/eslint-check/'];
const results = await Promise.all([
  run('build and types', [turbo, 'run', 'build', 'typecheck', '--output-logs=errors-only']),
  run('lint', ['node_modules/eslint/bin/eslint.js', ...lint]),
  run('translations', ['scripts/i18n-check.mjs']),
]);

const databaseUrl = testDatabaseUrl();
results.push(await run('tests', [turbo, 'run', 'test'], databaseUrl ? { DATABASE_URL: databaseUrl } : {}));

process.exitCode = results.every(Boolean) ? 0 : 1;

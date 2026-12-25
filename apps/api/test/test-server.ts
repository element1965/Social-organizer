import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const composeTestUrl = 'postgresql://organizer:organizer-dev@127.0.0.1:54329/social_organizer_test';
const invalidUrl = 'Tests require a local PostgreSQL DATABASE_URL with "test" in the database name.';
const dbPackage = new URL('../../../packages/db/package.json', import.meta.url);
const prismaCli = createRequire(dbPackage).resolve('prisma/build/index.js');

/** The local test server, with the maintenance database selected. */
export function testServerUrl(): URL {
  let url: URL;
  try {
    url = new URL(process.env.DATABASE_URL ?? composeTestUrl);
  } catch {
    throw new Error(invalidUrl);
  }
  const database = url.pathname.slice(1);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)
    || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    || !/^[a-z0-9_]*test[a-z0-9_]*$/i.test(database)) {
    throw new Error(invalidUrl);
  }

  // Discard URL options, including socket/host and schema overrides.
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  url.search = '';
  url.hash = '';
  url.pathname = '/postgres';
  return url;
}

export const testDatabaseName = () => `so_test_${randomUUID().replaceAll('-', '')}`;

export function pushSchema(url: URL): void {
  const schema = spawnSync(process.execPath, [prismaCli, 'db', 'push', '--skip-generate'], {
    cwd: fileURLToPath(new URL('.', dbPackage)),
    env: { ...process.env, DATABASE_URL: url.href },
    timeout: 45_000,
  });
  if (schema.status !== 0) {
    throw new Error(`Could not set up the disposable test schema (Prisma exit ${schema.status}).`);
  }
}

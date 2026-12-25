import { PrismaClient } from '@so/db';
import type { TestProject } from 'vitest/node';
import { pushSchema, testDatabaseName, testServerUrl } from './test-server.js';

/**
 * Prisma needs several seconds to create the schema, and every suite with a database used to wait for it on its own.
 * One database gets the schema here, and each suite takes a copy of it. Without a test server the suites that need
 * no database still run, and the others report the reason themselves.
 */
export default async function setup(project: TestProject) {
  project.provide('templateDatabase', null);
  let url: URL;
  try {
    url = testServerUrl();
  } catch {
    return;
  }
  const maintenance = new PrismaClient({ datasourceUrl: url.href });
  const name = testDatabaseName();
  const drop = async () => {
    await maintenance.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => {});
    await maintenance.$disconnect();
  };
  try {
    await maintenance.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
    url.pathname = `/${name}`;
    pushSchema(url);
    project.provide('templateDatabase', name);
  } catch {
    await drop();
    return;
  }
  return drop;
}

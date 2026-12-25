import { PrismaClient } from '@so/db';
import { inject, vi } from 'vitest';
import { pushSchema, testDatabaseName, testServerUrl } from './test-server.js';

declare module 'vitest' {
  export interface ProvidedContext {
    /** A database with the schema already in it, copied for each test file (see global-setup.ts). */
    templateDatabase: string | null;
  }
}

export async function createTestDatabase(onQuery?: () => void) {
  const url = testServerUrl();
  const maintenance = new PrismaClient({ datasourceUrl: url.href });
  const name = testDatabaseName();
  url.pathname = `/${name}`;
  const db = new PrismaClient({
    datasourceUrl: url.href,
    log: onQuery ? [{ emit: 'event', level: 'query' }] : [],
  });
  if (onQuery) db.$on('query', onQuery);

  let created = false;
  async function dispose() {
    try {
      await db.$disconnect();
    } finally {
      try {
        // Only drop the database this run successfully created.
        if (created) await maintenance.$executeRawUnsafe(`DROP DATABASE "${name}" WITH (FORCE)`);
      } finally {
        await maintenance.$disconnect();
      }
    }
  }

  try {
    const template = inject('templateDatabase');
    await maintenance.$executeRawUnsafe(`CREATE DATABASE "${name}"${template ? ` TEMPLATE "${template}"` : ''}`);
    created = true;
    if (!template) pushSchema(url);
    return { db, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

/** Pause after the raw read for this ID, keeping its real connection and any locks open. */
export function pauseAfterLockedRead(db: PrismaClient, id: string) {
  let signalRead!: (pid: number) => void;
  const read = new Promise<number>((resolve) => { signalRead = resolve; });
  let resume!: () => void;
  const paused = new Promise<void>((resolve) => { resume = resolve; });
  const transact = db.$transaction.bind(db);
  let seen = false;
  const spy = vi.spyOn(db, '$transaction').mockImplementation(((...args: Parameters<typeof transact>) => {
    const [operation, options] = args;
    if (typeof operation !== 'function') return transact(...args);
    return transact(async (tx) => {
      const query = tx.$queryRaw.bind(tx);
      const gated = new Proxy(tx, {
        get(target, key, receiver) {
          if (key !== '$queryRaw') return Reflect.get(target, key, receiver);
          return async (...queryArgs: Parameters<typeof query>) => {
            const result = await query(...queryArgs);
            if (!seen && queryArgs.slice(1).includes(id)) {
              seen = true;
              const [backend] = await query<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
              signalRead(backend!.pid);
              await paused;
            }
            return result;
          };
        },
      });
      return operation(gated);
    }, options);
  }) as typeof db.$transaction);
  return { read, resume, restore: () => spy.mockRestore() };
}

export async function isBlockingTransaction(db: PrismaClient, pid: number) {
  const [row] = await db.$queryRaw<{ waiting: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM pg_stat_activity
      WHERE datname = current_database() AND ${pid}::integer = ANY(pg_blocking_pids(pid))
    ) AS waiting
  `;
  return row!.waiting;
}

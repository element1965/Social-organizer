import type { Context } from '../context.js';
import { countConnections } from '../services/connection-request.service.js';

/**
 * One read shared by the queries of one HTTP request. The home screen sends up to 17 calls in one tRPC batch
 * and several of them need the same fact about the caller (is the account active, how many connections).
 * The answer lives as long as the request. Queries only: a mutation must read what is true when it runs.
 * Server-side callers have no `shared` map and always read.
 */
export function oncePerRequest<T>(ctx: Pick<Context, 'shared'>, key: string, read: () => PromiseLike<T>): Promise<T> {
  const known = ctx.shared?.get(key) as Promise<T> | undefined;
  if (known) return known;
  // Prisma promises start on `then`: an async wrapper starts this one now, once
  const answer = (async () => read())();
  ctx.shared?.set(key, answer);
  return answer;
}

/** countConnections of the signed-in person, once per request. */
export function directConnectionCount(ctx: Pick<Context, 'shared' | 'db'> & { userId: string }): Promise<number> {
  return oncePerRequest(ctx, 'directConnections', () => countConnections(ctx.db, ctx.userId));
}

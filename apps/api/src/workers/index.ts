import { REQUEST_BATCH_SIZE, type NeedRequestMessage } from '../services/delivery.service.js';
import { createHash } from 'node:crypto';
import { Queue, Worker, type Job, type JobsOptions } from 'bullmq';
import IORedis from 'ioredis';
import { processCycleClose } from './cycle-close.worker.js';
import { processCycleRenewalReminder } from './cycle-renewal-reminder.worker.js';
import { processExpireNotifications } from './expire-notifications.worker.js';
import { isNeedRequestMessage, processTgBroadcast, type TgBroadcastMessage } from './tg-broadcast.worker.js';
import { processScheduledPost } from './scheduled-post.worker.js';
import { processAutoChain } from './auto-chain.worker.js';
import { processCleanupBlockedPending } from './cleanup-blocked-pending.worker.js';
import { processPendingExpire } from './pending-expire.worker.js';
import { processOnboardingReminder } from './onboarding-reminder.worker.js';
import { processInactiveCleanup } from './inactive-cleanup.worker.js';
import { processResponseDigest } from './response-digest.worker.js';
import { processReNotify } from './re-notify.worker.js';
import { processSpecialNotify } from './special-notify.worker.js';

let connection: IORedis | null = null;

// Keep only recent job history. Without this BullMQ stores every finished job
// forever: the every-minute scheduler alone left ~380k completed jobs in Redis
// and filled its volume (COND-24).
const queueOpts = (redis: IORedis) => ({
  connection: redis,
  defaultJobOptions: {
    removeOnComplete: { age: 24 * 60 * 60, count: 100 },
    removeOnFail: { age: 7 * 24 * 60 * 60, count: 500 },
  },
});

function getRedisConnection(): IORedis {
  if (!connection) {
    connection = new IORedis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
  }
  return connection;
}

const queues = new Map<string, Queue>();

/** One Queue object per name: each new one adds listeners to the shared connection and is never freed. */
function getQueue(name: string): Queue {
  let queue = queues.get(name);
  if (!queue) {
    queue = new Queue(name, queueOpts(getRedisConnection()));
    queues.set(name, queue);
  }
  return queue;
}

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** Jobs that run on a clock. `retired`: the queue the job had to itself before they shared one, and its scheduler. */
export const SCHEDULED_JOBS: Record<string, { every: number; run: (job: Job) => Promise<void>; retired: [queue: string, scheduler: string] }> = {
  'cycle-close': { every: HOUR, run: processCycleClose, retired: ['collection-cycle-close', 'cycle-close-scheduler'] },
  // 3 days before the next cycle
  'cycle-renewal-reminder': { every: HOUR, run: processCycleRenewalReminder, retired: ['collection-cycle-renewal-reminder', 'cycle-renewal-reminder-scheduler'] },
  'expire-notifications': { every: HOUR, run: processExpireNotifications, retired: ['notification-expire', 'expire-scheduler'] },
  'scheduled-post': { every: MINUTE, run: processScheduledPost, retired: ['broadcast-scheduled-post', 'scheduled-post-scheduler'] },
  'auto-chain': { every: 30 * MINUTE, run: processAutoChain, retired: ['broadcast-auto-chain', 'auto-chain-scheduler'] },
  'cleanup-blocked-pending': { every: HOUR, run: processCleanupBlockedPending, retired: ['cleanup-blocked-pending', 'cleanup-blocked-pending-scheduler'] },
  // Unconfirmed connection requests past 24 hours
  'pending-expire': { every: 15 * MINUTE, run: processPendingExpire, retired: ['pending-expire', 'pending-expire-scheduler'] },
  'onboarding-reminder': { every: HOUR, run: processOnboardingReminder, retired: ['onboarding-reminder', 'onboarding-reminder-scheduler'] },
  // Accounts with no sign-in for 2 years
  'inactive-account-cleanup': { every: 24 * HOUR, run: processInactiveCleanup, retired: ['inactive-account-cleanup', 'inactive-account-cleanup-scheduler'] },
  // Repeat waves for emergency collections: the 12-hour gate is per collection
  're-notify': { every: HOUR, run: processReNotify, retired: ['collection-re-notify', 're-notify-scheduler'] },
  // Author/Developer collections told to people who already helped
  'special-notify': { every: HOUR, run: processSpecialNotify, retired: ['special-notify', 'special-notify-scheduler'] },
};

/**
 * Jobs that no longer exist. `name`: their schedule in the shared queue, removed on every start (runScheduledJob ignores
 * a tick that is already waiting). `queue` and `scheduler`: the queue of their own from before the jobs shared one.
 */
const REMOVED_JOBS = [{ name: 'review-close', queue: 'collection-review-close', scheduler: 'review-close-scheduler' }] as const;

const SCHEDULED_QUEUE = 'scheduled-jobs';
/**
 * A new schedule fires at once. On the first start it waits until the process of the previous deploy is surely gone,
 * so the two never run the same job together; schedules that already exist keep their time.
 */
const FIRST_SCHEDULE_DELAY = 3 * MINUTE;
/** The old queues go only when this start has proved healthy: after a failed deploy the previous one still needs them. */
const RETIRE_DELAY = 10 * MINUTE;
/** An idle worker asks Redis again after this many seconds; a new job wakes it at once. */
const IDLE_BLOCK_SECONDS = 30;

const running = new Set<string>();

/** Runs one tick. A job still busy with its previous tick skips this one: two runs of it never overlap. */
export async function runScheduledJob(job: Job, jobs = SCHEDULED_JOBS): Promise<void> {
  const scheduled = jobs[job.name];
  if (!scheduled) return;
  if (running.has(job.name)) {
    console.warn(`[Jobs] ${job.name} is still running, this tick is skipped`);
    return;
  }
  running.add(job.name);
  try {
    await scheduled.run(job);
  } finally {
    running.delete(job.name);
  }
}

/**
 * Every scheduled job used to have a queue and a worker of its own, and each worker keeps a connection that
 * asks Redis for work all day. The old queues hold nothing but clock ticks: they are removed once.
 */
async function removeRetiredQueues(redis: IORedis): Promise<void> {
  const retired = [
    ...Object.values(SCHEDULED_JOBS).map((job) => job.retired),
    ...REMOVED_JOBS.map(({ queue, scheduler }) => [queue, scheduler] as const),
    ['collection-check-block', null] as const,
  ];
  for (const [name, scheduler] of retired) {
    if (!(await redis.exists(`bull:${name}:meta`))) continue;
    const queue = new Queue(name, { connection: redis });
    if (scheduler) await queue.removeJobScheduler(scheduler);
    await queue.obliterate({ force: true });
    await queue.close();
    console.log(`[Jobs] Removed the retired queue ${name}`);
  }
}

/** Sets the schedule of every job and takes out the ones of removed jobs. One failure does not stop the others. */
export async function syncSchedulers(queue: Pick<Queue, 'upsertJobScheduler' | 'removeJobScheduler'>): Promise<void> {
  await Promise.all([
    ...REMOVED_JOBS.map(({ name }) =>
      queue.removeJobScheduler(name).catch((err) => console.error(`[Jobs] the schedule of ${name} was not removed:`, err))),
    ...Object.entries(SCHEDULED_JOBS).map(([name, { every }]) =>
      queue.upsertJobScheduler(name, { every }, { name }).catch((err) => console.error(`[Jobs] ${name} was not scheduled:`, err))),
  ]);
}

function startWorker<T>(name: string, run: (job: Job<T>) => Promise<void>, concurrency = 1): void {
  const worker = new Worker<T>(name, run, { connection: getRedisConnection(), concurrency, drainDelay: IDLE_BLOCK_SECONDS });
  worker.on('failed', (job, err) => console.error(`[Jobs] ${name}/${job?.name ?? '?'} failed:`, err.message));
}

export function setupQueues(): void {
  const redis = getRedisConnection();
  redis.on('connect', () => console.log('[Redis] Connected'));
  redis.on('error', (err) => console.error('[Redis] Error:', err.message));

  // A slot for every job: all hourly ones fall due together, and a long mailing must not hold back the others
  startWorker(SCHEDULED_QUEUE, runScheduledJob, Object.keys(SCHEDULED_JOBS).length);
  setTimeout(() => {
    void syncSchedulers(getQueue(SCHEDULED_QUEUE));
  }, FIRST_SCHEDULE_DELAY);

  // Event-driven: Telegram messages, and responses to a collection grouped into one message (SO-45)
  startWorker('telegram-broadcast', processTgBroadcast);
  startWorker('response-digest', processResponseDigest);

  setTimeout(() => {
    removeRetiredQueues(redis).catch((err) => console.error('[Jobs] Retired queues were not removed:', err));
  }, RETIRE_DELAY);

  console.log('BullMQ: all queues and workers initialized');
}

/** Messages per queue job: 250 take about ten seconds to send, so that is the longest a wave waits behind one. */
export const TG_JOB_SIZE = 250;
/** BullMQ priorities (1 is first): a Need's wave goes before a mailing to everyone. */
export const TG_PRIORITY = { wave: 1, bulk: 10 } as const;

/**
 * Enqueue Telegram messages. Request waves share an eligibility read per short batch. Each SQL intent
 * still has its own lease, retry schedule and receipt.
 */
export async function enqueueTgBroadcast(messages: TgBroadcastMessage[], kind: keyof typeof TG_PRIORITY = 'wave'): Promise<void> {
  if (messages.length === 0) return;
  await getQueue('telegram-broadcast').addBulk(tgJobs(messages, kind));
}

/** Build stable Need jobs and keep request batches in recipient order. */
export function tgJobs(messages: TgBroadcastMessage[], kind: keyof typeof TG_PRIORITY) {
  const jobs: Array<{ name: string; data: { messages: TgBroadcastMessage[] }; opts: JobsOptions & { priority: number } }> = [];
  const broadcast: TgBroadcastMessage[] = [];
  const requests: NeedRequestMessage[] = [];
  for (const msg of messages) {
    if (!msg.delivery) {
      broadcast.push(msg);
      continue;
    }
    if (isNeedRequestMessage(msg)) {
      requests.push(msg);
      continue;
    }
    const { userId, eventKey } = msg.delivery;
    const id = createHash('sha256').update(JSON.stringify([userId, eventKey])).digest('hex');
    jobs.push({
      name: 'tg-broadcast',
      data: { messages: [msg] },
      // The SQL intent owns retry timing. A completed or failed job can be re-enqueued for a due intent.
      opts: { priority: TG_PRIORITY[kind], jobId: `need-${id}`, removeOnComplete: true, removeOnFail: true },
    });
  }
  for (let from = 0; from < requests.length; from += REQUEST_BATCH_SIZE) {
    const messages = requests.slice(from, from + REQUEST_BATCH_SIZE);
    const keys = messages.map(({ delivery }) => JSON.stringify([delivery.userId, delivery.eventKey])).sort();
    const id = createHash('sha256').update(JSON.stringify(keys)).digest('hex');
    jobs.push({
      name: 'tg-broadcast', data: { messages },
      opts: { priority: TG_PRIORITY[kind], jobId: `need-request-${id}`, removeOnComplete: true, removeOnFail: true },
    });
  }
  for (let from = 0; from < broadcast.length; from += TG_JOB_SIZE) {
    jobs.push({ name: 'tg-broadcast', data: { messages: broadcast.slice(from, from + TG_JOB_SIZE) }, opts: { priority: TG_PRIORITY[kind] } });
  }
  return jobs;
}

/**
 * Plans the grouped "new responses" message for a collection (SO-45). One delayed job per collection and
 * time window (job id), so all intentions in the window become one message. Returns false without Redis.
 */
export async function enqueueResponseDigest(collectionId: string, delayMs: number): Promise<boolean> {
  if (!process.env.REDIS_URL) return false;
  const windowId = Math.floor(Date.now() / delayMs);
  await getQueue('response-digest').add('response-digest', { collectionId }, { jobId: `resp-${collectionId}-${windowId}`, delay: delayMs });
  return true;
}

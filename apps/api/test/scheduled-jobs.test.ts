import type { Job } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.JWT_SECRET = 'local-scheduled-jobs-test-key';
  delete process.env.REDIS_URL;
});
const { runScheduledJob, syncSchedulers, SCHEDULED_JOBS } = await import('../src/workers/index.js');

describe('scheduled jobs in one queue', () => {
  it('never runs two ticks of one job at the same time, and other jobs do not wait for it', async () => {
    let finish!: () => void;
    const slow = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const quick = vi.fn(async () => {});
    const jobs = {
      slow: { every: 1, run: slow, retired: ['', ''] as [string, string] },
      quick: { every: 1, run: quick, retired: ['', ''] as [string, string] },
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const first = runScheduledJob({ name: 'slow' } as Job, jobs);
    await runScheduledJob({ name: 'slow' } as Job, jobs);
    await runScheduledJob({ name: 'quick' } as Job, jobs);
    expect(slow).toHaveBeenCalledTimes(1);
    expect(quick).toHaveBeenCalledTimes(1);
    finish();
    await first;
    const again = runScheduledJob({ name: 'slow' } as Job, jobs);
    expect(slow).toHaveBeenCalledTimes(2);
    finish();
    await again;
    warn.mockRestore();
  });

  it('passes a failure on and is ready for the next tick', async () => {
    const run = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined);
    const jobs = { fails: { every: 1, run, retired: ['', ''] as [string, string] } };
    await expect(runScheduledJob({ name: 'fails' } as Job, jobs)).rejects.toThrow('boom');
    await runScheduledJob({ name: 'fails' } as Job, jobs);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('keeps every job of the old queues, at the same interval', () => {
    const minutes = Object.fromEntries(Object.entries(SCHEDULED_JOBS).map(([name, { every }]) => [name, every / 60_000]));
    expect(minutes).toEqual({
      'cycle-close': 60, 'cycle-renewal-reminder': 60, 'expire-notifications': 60, 'scheduled-post': 1, 'auto-chain': 30,
      'cleanup-blocked-pending': 60, 'pending-expire': 15, 'onboarding-reminder': 60,
      'inactive-account-cleanup': 1440, 're-notify': 60, 'special-notify': 60,
    });
  });

  it('takes the schedule of a removed job out of Redis on start and sets the others', async () => {
    const queue = { upsertJobScheduler: vi.fn(async () => ({})), removeJobScheduler: vi.fn(async () => true) };
    await syncSchedulers(queue as never);
    expect(queue.removeJobScheduler.mock.calls).toEqual([['review-close']]);
    expect(queue.upsertJobScheduler.mock.calls.map(([name]: unknown[]) => name)).toEqual(Object.keys(SCHEDULED_JOBS));
  });

  it('goes on with the other schedules when one cannot be removed or set', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const refuse = async () => { throw new Error('Redis is away'); };
    const queue = { upsertJobScheduler: vi.fn(refuse), removeJobScheduler: vi.fn(refuse) };
    await expect(syncSchedulers(queue as never)).resolves.toBeUndefined();
    expect(queue.upsertJobScheduler).toHaveBeenCalledTimes(Object.keys(SCHEDULED_JOBS).length);
    error.mockRestore();
  });

  it('does nothing on a leftover tick of a removed job', async () => {
    const run = vi.fn();
    await expect(runScheduledJob({ name: 'review-close' } as Job, { other: { every: 1, run, retired: ['', ''] } })).resolves.toBeUndefined();
    await expect(runScheduledJob({ name: 'review-close' } as Job)).resolves.toBeUndefined();
    expect(run).not.toHaveBeenCalled();
  });
});

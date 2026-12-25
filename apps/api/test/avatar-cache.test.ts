import { describe, expect, it, vi } from 'vitest';
import { createAvatarCache } from '../src/services/avatar-cache.service.js';
import type { AvatarFetchResult } from '../src/services/image-proxy.service.js';

const HOUR = 60 * 60 * 1000;
const photo = (size = 100): AvatarFetchResult => ({ ok: true, contentType: 'image/jpeg', body: Buffer.alloc(size) });
const refused = (status: number): AvatarFetchResult => ({ ok: false, status, error: 'x' });
const url = (name: string) => `https://t.me/i/userpic/320/${name}.jpg`;

function setup(answer: (url: string) => AvatarFetchResult | Promise<AvatarFetchResult>, limits: { maxBytes?: number; maxEntries?: number } = {}) {
  let clock = 1_000_000;
  const fetchAvatar = vi.fn(async (address: string) => answer(address));
  const cache = createAvatarCache(fetchAvatar, { ...limits, now: () => clock });
  return { cache, fetchAvatar, advance: (ms: number) => { clock += ms; } };
}

describe('photo proxy cache', () => {
  it('asks the host once for people who look at the same photo, also at the same moment', async () => {
    const { cache, fetchAvatar } = setup(() => photo());
    const answers = await Promise.all([cache.get(url('a')), cache.get(url('a')), cache.get(url('a'))]);
    await cache.get(url('a'));
    expect(answers.every((a) => a.ok)).toBe(true);
    expect(fetchAvatar).toHaveBeenCalledTimes(1);
  });

  it('gives an ageing photo at once and renews it behind the scenes', async () => {
    let size = 10;
    const { cache, fetchAvatar, advance } = setup(() => photo(size));
    await cache.get(url('a'));
    size = 20;
    advance(7 * HOUR);
    expect(await cache.get(url('a'))).toMatchObject({ body: Buffer.alloc(10) });
    await vi.waitFor(async () => expect(await cache.get(url('a'))).toMatchObject({ body: Buffer.alloc(20) }));
    expect(fetchAvatar).toHaveBeenCalledTimes(2);
    // Older than a day: never shown without asking
    size = 30;
    advance(25 * HOUR);
    expect(await cache.get(url('a'))).toMatchObject({ body: Buffer.alloc(30) });
  });

  it('remembers that there is no photo, but a failure of the host only briefly', async () => {
    let status = 415;
    const { cache, fetchAvatar, advance } = setup(() => refused(status));
    await cache.get(url('letter'));
    expect(await cache.get(url('letter'))).toMatchObject({ status: 415 });
    expect(fetchAvatar).toHaveBeenCalledTimes(1);

    status = 500;
    await cache.get(url('down'));
    await cache.get(url('down'));
    expect(fetchAvatar).toHaveBeenCalledTimes(2);
    advance(61_000);
    await cache.get(url('down'));
    expect(fetchAvatar).toHaveBeenCalledTimes(3);
  });

  it('keeps a photo it has when the host fails, and turns a thrown error into an answer', async () => {
    let fail = false;
    const { cache, fetchAvatar, advance } = setup(() => {
      if (fail) throw new Error('network');
      return photo(10);
    });
    await cache.get(url('a'));
    fail = true;
    advance(7 * HOUR);
    await cache.get(url('a'));
    await vi.waitFor(() => expect(fetchAvatar).toHaveBeenCalledTimes(2));
    expect(await cache.get(url('a'))).toMatchObject({ ok: true });
    expect(await cache.get(url('b'))).toMatchObject({ ok: false, status: 502 });
  });

  it('stays within its memory limit and drops what was used longest ago', async () => {
    const { cache, fetchAvatar } = setup(() => photo(1000), { maxBytes: 6000 });
    for (const name of ['a', 'b', 'c', 'd']) await cache.get(url(name));
    await cache.get(url('a')); // used again
    await cache.get(url('e'));
    expect(cache.stats().bytes).toBeLessThanOrEqual(6000);
    const before = fetchAvatar.mock.calls.length;
    await cache.get(url('a'));
    expect(fetchAvatar).toHaveBeenCalledTimes(before);
    await cache.get(url('b'));
    expect(fetchAvatar).toHaveBeenCalledTimes(before + 1);
  });

  it('refuses hosts outside the list without a request', async () => {
    const { cache, fetchAvatar } = setup(() => photo());
    for (const bad of [undefined, '', 'http://t.me/a.jpg', 'https://example.com/a.jpg', 'https://t.me@example.com/a.jpg']) {
      expect(await cache.get(bad)).toMatchObject({ ok: false, status: 400 });
    }
    expect(fetchAvatar).not.toHaveBeenCalled();
  });
});

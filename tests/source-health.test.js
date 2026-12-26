/** @jest-environment node */
/* eslint-env jest */
import { createSourceHealth } from '@/lib/source-health';
import { getUpstashRedisClient } from '@/lib/upstash.db';

jest.mock('@/lib/upstash.db', () => ({ getUpstashRedisClient: jest.fn() }));

const origStorage = process.env.NEXT_PUBLIC_STORAGE_TYPE;
const a = {
  key: 'first',
  api: 'https://a.invalid/?secret=redacted',
  name: 'A',
};
const b = { key: 'second', api: 'https://b.invalid/', name: 'B' };
const t = 1710000000000;
let persisted;
let redis;
beforeEach(() => {
  process.env.NEXT_PUBLIC_STORAGE_TYPE = 'upstash';
  persisted = null;
  redis = {
    get: jest.fn(async () => persisted),
    eval: jest.fn(async (_, keys, [expected, update]) => {
      if ((persisted || '') !== expected) return persisted || '';
      persisted = update;
      return 1;
    }),
  };
  getUpstashRedisClient.mockReturnValue(redis);
});
afterAll(() => {
  if (origStorage === undefined) delete process.env.NEXT_PUBLIC_STORAGE_TYPE;
  else process.env.NEXT_PUBLIC_STORAGE_TYPE = origStorage;
});

async function scan(seconds, outcome = 'timeout', elapsedMs = 8000) {
  const batch = await createSourceHealth([a, b], t + seconds * 1000);
  batch.observe(a, { outcome, elapsedMs });
  await batch.commit();
  return batch;
}

test('three distinct failures pause only that endpoint and a successful probe restores it', async () => {
  await scan(0);
  await scan(5);
  const second = await scan(30);
  expect(second.stateFor(a).failures).toBe(1);
  const third = await scan(60);
  expect(third.active).toEqual([a, b]);
  const next = await createSourceHealth([a, b], t + 65000);
  expect(next.active).toEqual([b]);
  expect(next.stateFor(a)).toMatchObject({ failures: 3, retryAt: t + 960000 });
  expect(persisted).not.toContain('secret');
  expect(persisted).not.toContain('first');
  expect(persisted).not.toContain('https:');
  const changed = { ...a, api: 'https://replaced.invalid' };
  expect((await createSourceHealth([changed, b], t + 66000)).active).toEqual([
    changed,
    b,
  ]);
  expect((await createSourceHealth([a], t + 79000)).active).toEqual([a]);
  expect((await createSourceHealth([a, b], t + 960000)).active).toEqual([a, b]);
  await scan(961, 'ok', 231);
  const recovered = await createSourceHealth([a, b], t + 962000);
  expect(recovered.stateFor(a).failures).toBe(0);
  expect(recovered.active).toEqual([a, b]);
});

test('manual failure cannot extend the pause, a fresh empty response clears it early', async () => {
  for (const seconds of [0, 30, 60, 220]) await scan(seconds);
  const manual = await scan(222, 'ok', 170);
  expect(manual.stateFor(a).retryAt).toBe(t + 960000);
  expect((await createSourceHealth([a, b], t + 223000)).active).toEqual([a, b]);
});

test('a slow but reachable source remains searchable and gets lower priority until recovery', async () => {
  for (const seconds of [0, 30, 60]) await scan(seconds, 'ok', 5000);
  expect((await createSourceHealth([a, b], t + 61000)).active).toEqual([b, a]);
  await scan(90, 'ok', 40);
  expect((await createSourceHealth([a, b], t + 91000)).active).toEqual([a, b]);
});

test('out-of-order batches do not undo recovery or drop observations for another endpoint', async () => {
  const stale = await createSourceHealth([a, b], t);
  stale.observe(a, { outcome: 'http', elapsedMs: 500, status: 503 });
  stale.observe(b, { outcome: 'network', elapsedMs: 10 });
  await scan(40, 'ok', 100);
  await stale.commit();
  const latest = await createSourceHealth([a, b], t + 50000);
  expect(latest.stateFor(a).failures).toBe(0);
  expect(latest.stateFor(b).failures).toBe(1);
});

test('do not penalize a fleet-wide outage or cache-only request', async () => {
  const sites = Array.from({ length: 9 }, (_, i) => ({
    ...a,
    key: 'source' + i,
  }));
  const batch = await createSourceHealth(sites, t);
  for (const site of sites)
    batch.observe(site, { outcome: 'network', elapsedMs: 100 });
  await batch.commit();
  await (await createSourceHealth(sites, t + 5000)).commit();
  expect(redis.eval).not.toHaveBeenCalled();
  expect(redis.get).toHaveBeenCalledTimes(2);
});

test('bad storage is optional, an empty authorized list needs no storage', async () => {
  redis.get.mockRejectedValue(new Error('unavailable'));
  const empty = await createSourceHealth([], t);
  expect(empty.active).toEqual([]);
  expect(redis.get).not.toHaveBeenCalled();
  const batch = await scan(0);
  expect(batch.active).toEqual([a, b]);
  expect(batch.available).toBe(false);
  expect(redis.eval).not.toHaveBeenCalled();
});

test('another failed trial produces a longer pause, then stale failures expire', async () => {
  for (const n of [0, 30, 60, 961]) await scan(n);
  const paused = await createSourceHealth([a, b], t + 962000);
  expect(paused.stateFor(a)).toMatchObject({
    failures: 4,
    retryAt: t + 4561000,
  });
  const expired = await createSourceHealth([a, b], t + 26 * 3600000);
  expect(expired.stateFor(a)).toBeUndefined();
  expect(expired.active).toEqual([a, b]);
});

test('slow storage times out without blocking source selection', async () => {
  jest.useFakeTimers('modern');
  try {
    redis.get.mockReturnValue(new Promise(() => undefined));
    const pending = createSourceHealth([a, b], t);
    for (let i = 0; i < 6; i++) await Promise.resolve();
    jest.advanceTimersByTime(751);
    expect((await pending).active).toEqual([a, b]);
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});

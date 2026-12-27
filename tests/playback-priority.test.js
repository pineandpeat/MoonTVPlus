/* eslint-env jest */
import {
  rankByRecentPlayback,
  rememberProbes,
  runQuickProbes,
  playbackTier,
  scoreQuickPlayback,
  isFreshSearch,
} from '@/lib/playback-priority';

const good = { loadSpeed: '1.2 MB/s', bitrate: '4.5 Mbps', pingTime: 90 };
const slow = { loadSpeed: '120 KB/s', bitrate: '4.0 Mbps', pingTime: 15 };
const failure = { hasError: true, loadSpeed: '未知', errorType: 'unreachable' };
const sites = Array.from({ length: 15 }, (_, i) => ({
  source: 's' + i,
  id: 'id' + i,
  title: 'private title',
  episodes: ['https://private.invalid/video'],
}));

beforeEach(() => {
  jest.useFakeTimers('modern');
  sessionStorage.clear();
});
afterEach(() => jest.useRealTimers());
test('fast probes cap concurrency, do not start the rest after success and cancel hung losers', async () => {
  let active = 0,
    peak = 0,
    aborted = 0;
  const probe = jest.fn(
    (site, signal) =>
      new Promise((resolve) => {
        active++;
        peak = Math.max(peak, active);
        if (site === sites[1]) {
          active--;
          resolve(good);
          return;
        }
        signal.addEventListener('abort', () => {
          active--;
          aborted++;
          resolve(failure);
        });
      })
  );
  const result = runQuickProbes(
    sites,
    probe,
    (info) => playbackTier(info) === 'smooth'
  );
  await Promise.resolve();
  await Promise.resolve();
  expect(probe).toHaveBeenCalledTimes(3);
  jest.advanceTimersByTime(500);
  await expect(result).resolves.toEqual([good]);
  expect(peak).toBeLessThanOrEqual(3);
  expect(active).toBe(0);
  expect(aborted).toBe(2);
  expect(jest.getTimerCount()).toBe(0);
});

test('failed and below-bitrate candidates do not prevent trying the next source', async () => {
  const probe = jest.fn(async (s) =>
    s === sites[4] ? good : s === sites[0] ? slow : failure
  );
  const result = await runQuickProbes(
    sites,
    probe,
    (v) => playbackTier(v) === 'smooth'
  );
  expect(result).toContain(good);
  expect(probe.mock.calls.length).toBeLessThan(sites.length);
  expect(jest.getTimerCount()).toBe(0);
});

test('a deadline bounds all hung probes, ignored cancellations never look like real failures', async () => {
  const signals = [];
  const result = runQuickProbes(
    sites,
    (_, signal) => {
      signals.push(signal);
      return new Promise(() => undefined);
    },
    () => false
  );
  jest.advanceTimersByTime(12000);
  expect(signals).toHaveLength(3);
  expect(signals.every((s) => s.aborted)).toBe(true);
  await expect(result).resolves.toEqual([]);
});
test('errors from individual probes and an empty candidate list cannot leave selection pending', async () => {
  await expect(runQuickProbes([], jest.fn(), () => true)).resolves.toEqual([]);
  const probe = jest.fn(async () => {
    throw new Error('unavailable');
  });
  await expect(
    runQuickProbes(sites.slice(0, 2), probe, () => true)
  ).resolves.toEqual([]);
  expect(jest.getTimerCount()).toBe(0);
});

test('manual weights beat local hints, and the session stores no media details', () => {
  const sources = sites.slice(0, 5);
  sources[4] = { ...sources[4], weight: 8 };
  rememberProbes([
    { source: sources[0], testResult: failure },
    { source: sources[1], testResult: slow },
    { source: sources[3], testResult: good },
  ]);
  expect(rankByRecentPlayback(sources).map((s) => s.source)).toEqual([
    's4',
    's3',
    's2',
    's1',
    's0',
  ]);
  expect(JSON.stringify(sessionStorage)).not.toContain('private');
  expect(JSON.stringify(sessionStorage)).not.toContain('id0');
  expect(sources[0]).toBe(sites[0]);
  jest.advanceTimersByTime(15 * 60 * 1000);
  expect(rankByRecentPlayback(sources).map((s) => s.source)).toEqual([
    's4',
    's0',
    's1',
    's2',
    's3',
  ]);
});

test('low bitrate streams, unmeasured and unsupported sources are not falsely marked slow', () => {
  expect(playbackTier({ loadSpeed: '250 KB/s', bitrate: '500 Kbps' })).toBe(
    'smooth'
  );
  expect(playbackTier({ loadSpeed: '1.0 MB/s', bitrate: '12 Mbps' })).toBe(
    'slow'
  );
  expect(playbackTier({ loadSpeed: '未知' })).toBe('unknown');
  expect(playbackTier({ unsupported: true, hasError: true })).toBe('unknown');
});
test('a search left open cannot keep a stale source list indefinitely', () => {
  expect(isFreshSearch(Date.now())).toBe(true);
  expect(isFreshSearch(undefined)).toBe(false);
  expect(isFreshSearch(Date.now() + 60000)).toBe(false);
  expect(isFreshSearch(Date.now() - 10 * 60 * 1000)).toBe(false);
});

test('quick selection needs a decodable frame and sustainable transfers', () => {
  const measured = { ...good, bufferRatio: 2, slowestRatio: 1.5 };
  expect(playbackTier(measured)).toBe('unknown');
  const ready = { ...measured, startupMs: 800 };
  expect(playbackTier(ready)).toBe('smooth');
  expect(playbackTier({ ...ready, bufferRatio: 1.1 })).toBe('slow');
  expect(playbackTier({ ...ready, slowestRatio: 0.55 })).toBe('slow');
  expect(playbackTier({ ...ready, hasError: true })).toBe('failed');
  expect(scoreQuickPlayback(ready, 72)).toBeGreaterThan(
    scoreQuickPlayback({ ...ready, startupMs: 4700 }, 95)
  );
  expect(scoreQuickPlayback(good, 72)).toBe(72);
});

test('a single hanging source does not postpone selection longer than eight seconds', async () => {
  const result = runQuickProbes(
    [good],
    () => new Promise(() => undefined),
    () => false
  );
  jest.advanceTimersByTime(8000);
  await expect(result).resolves.toEqual([]);
  expect(jest.getTimerCount()).toBe(0);
});

test('leaving the player cancels the whole batch before a stale callback can score a source', async () => {
  const parent = new AbortController();
  const aborts = [];
  const result = runQuickProbes(
    sites,
    (item, signal) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => {
          aborts.push(item.source);
          resolve(failure);
        });
      }),
    () => true,
    parent.signal
  );
  parent.abort();
  await expect(result).resolves.toEqual([]);
  expect(aborts).toHaveLength(3);
  expect(jest.getTimerCount()).toBe(0);
});

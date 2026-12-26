import { createHash } from 'crypto';
import { z } from 'zod';

import type { ApiSite } from '@/lib/config';
import type { SourceSample } from '@/lib/source-probe';

const KEY = 'moontv:cms-health:v1';
const DAY = 86400000;
const MIN_INTERVAL = 30000;
const SLOW_MS = 4000;
const PAUSE_MS = 15 * 60000;

const recordSchema = z.object({
  at: z.number().finite(),
  outcome: z.enum(['ok', 'http', 'network', 'invalid', 'timeout']),
  elapsedMs: z.number().nonnegative(),
  status: z.number().optional(),
  failures: z.number().int().nonnegative(),
  slow: z.number().int().nonnegative(),
  retryAt: z.number().finite(),
});
const snapshotSchema = z.record(recordSchema);
type HealthRecord = z.infer<typeof recordSchema>;
type Snapshot = z.infer<typeof snapshotSchema>;

// No queries, user IDs, endpoint URLs, tokens or media data in this shared key.
function identity(site: ApiSite) {
  return createHash('sha256')
    .update(JSON.stringify([site.key, site.api]))
    .digest('hex')
    .slice(0, 24);
}

function advance(
  previous: HealthRecord | undefined,
  sample: SourceSample,
  at: number
): HealthRecord | undefined {
  if (previous && previous.at >= at) return previous;
  const success = sample.outcome === 'ok';
  const repeated = previous && at - previous.at < MIN_INTERVAL;
  if (
    previous &&
    !success &&
    (previous.retryAt > at || (repeated && previous.failures))
  ) {
    return previous;
  }
  const failures = success ? 0 : (previous?.failures || 0) + 1;
  const slow =
    success && sample.elapsedMs >= SLOW_MS
      ? (previous?.slow || 0) + (repeated && previous?.slow ? 0 : 1)
      : 0;
  const cooldown = failures < 3 ? 0 : failures === 3 ? PAUSE_MS : PAUSE_MS * 4;
  return {
    ...sample,
    at,
    failures,
    slow,
    retryAt: cooldown ? at + cooldown : 0,
  };
}

function decode(raw: string, now: number): Snapshot {
  if (!raw) return {};
  const entries = snapshotSchema.parse(JSON.parse(raw.slice(3)));
  return Object.fromEntries(
    Object.entries(entries).filter(
      ([, entry]) => entry.at >= now - DAY && entry.at <= now + 60000
    )
  );
}

// Upstash is shared across Vercel workers. Commit one batch atomically, merging
// concurrent observations without a read/write pair for every source.
const compareAndSet = [
  "local old = redis.call('GET', KEYS[1]) or ''",
  'if old ~= ARGV[1] then return old end',
  "redis.call('SET', KEYS[1], ARGV[2], 'EX', 86400)",
  'return 1',
].join('\n');
let localSnapshot = '';

async function bounded<T>(operation: () => Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 750);
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export async function createSourceHealth(sites: ApiSite[], now = Date.now()) {
  const shared = process.env.NEXT_PUBLIC_STORAGE_TYPE === 'upstash';
  const read = sites.length
    ? await bounded(async () => {
        const redis = shared
          ? (await import('@/lib/upstash.db')).getUpstashRedisClient()
          : undefined;
        const raw = redis
          ? (await redis.get<string>(KEY)) ?? ''
          : localSnapshot;
        return { raw, entries: decode(raw, now), redis };
      })
    : { raw: '', entries: {} as Snapshot, redis: undefined };
  const entries = read?.entries ?? {};
  const samples = new Map<string, SourceSample>();
  const stateFor = (site: ApiSite): HealthRecord | undefined =>
    entries[identity(site)];
  const slow = (site: ApiSite) => (stateFor(site)?.slow ?? 0) >= 3;
  const ready = sites.filter((site) => (stateFor(site)?.retryAt || 0) <= now);
  // A restricted user with only one authorized source must still be able to try it.
  const active = (ready.length ? ready : sites.slice()).sort(
    (a, b) => Number(slow(a)) - Number(slow(b))
  );

  async function commit() {
    if (!read || !samples.size) return;
    // A broad outage is more likely to be our network. Still accept recovery.
    const failed = Array.from(samples.values()).filter(
      (s) => s.outcome !== 'ok'
    ).length;
    if (sites.length >= 5 && failed >= 0.8 * sites.length) {
      samples.forEach((s, id) => {
        if (s.outcome !== 'ok') samples.delete(id);
      });
    }
    if (!samples.size) return;
    return bounded(async () => {
      let raw = read.raw;
      for (let attempt = 0; attempt < 3; attempt++) {
        const updated = decode(raw, now);
        samples.forEach((sample, id) => {
          const next = advance(updated[id], sample, now);
          if (next) updated[id] = next;
        });
        const recent = Object.entries(updated)
          .sort(([, a], [, b]) => b.at - a.at)
          .slice(0, 1000);
        // Prefix keeps the SDK from decoding the CAS token automatically.
        const encoded = 'v1:' + JSON.stringify(Object.fromEntries(recent));
        if (raw === encoded) return true;
        if (!read.redis) {
          if (raw === localSnapshot) {
            localSnapshot = encoded;
            return true;
          }
          raw = localSnapshot;
          continue;
        }
        const result = await read.redis.eval(
          compareAndSet,
          [KEY],
          [raw, encoded]
        );
        if (result === 1) return true;
        if (typeof result !== 'string') return false;
        raw = result;
      }
      return false;
    });
  }

  return {
    available: !!read,
    shared,
    active,
    stateFor,
    slow,
    commit,
    observe(site: ApiSite, sample: SourceSample) {
      samples.set(identity(site), sample);
    },
  };
}

export async function getSourceHealthReport(sites: ApiSite[]) {
  const now = Date.now();
  const health = await createSourceHealth(sites, now);
  const issues = sites.flatMap((site) => {
    const state = health.stateFor(site);
    if (!state || (!state.failures && !health.slow(site))) return [];
    return [
      {
        name: site.name,
        ...state,
        mode:
          state.retryAt > now ? 'cooling' : state.failures ? 'retry' : 'slow',
      },
    ];
  });
  return {
    available: health.available,
    shared: health.shared,
    total: sites.length,
    checked: sites.filter((site) => health.stateFor(site)).length,
    cooling: issues.filter((s) => s.mode === 'cooling').length,
    slow: issues.filter((s) => s.mode === 'slow').length,
    issues,
  };
}

export type SourceHealthReport = Awaited<
  ReturnType<typeof getSourceHealthReport>
>;

import { type NextRequest, NextResponse } from 'next/server';

import { getConfig } from '@/lib/config';
import { createSourceHealth } from '@/lib/source-health';
import { probeSource } from '@/lib/source-probe';

import { checkSourceAdmin } from '../access';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const denied = await checkSourceAdmin(request);
  if (denied) return denied;
  const keyword = new URL(request.url).searchParams.get('q')?.trim();
  if (!keyword) {
    return NextResponse.json({ error: '搜索关键词不能为空' }, { status: 400 });
  }

  // 手动检测始终发出新请求，暂避中的源也能提前恢复。手动禁用的源保持原样。
  const sites = (await getConfig()).SourceConfig.filter(
    (site) => !site.disabled
  );
  const health = await createSourceHealth(sites);
  const stop = new AbortController();
  const abort = () => stop.abort();
  if (request.signal.aborted) abort();
  else request.signal.addEventListener('abort', abort, { once: true });

  const stream = new ReadableStream({
    async start(controller) {
      const encoder = new TextEncoder();
      function send(event: Record<string, unknown>) {
        if (!stop.signal.aborted) {
          controller.enqueue(
            encoder.encode('data: ' + JSON.stringify(event) + '\n\n')
          );
        }
      }
      try {
        send({ type: 'start', totalSources: sites.length });
        let completedSources = 0;
        await Promise.all(
          sites.map(async (site) => {
            const result = await probeSource(site, keyword, 1, stop.signal);
            if (result.kind === 'cancelled') return;
            health.observe(site, result.sample);
            const valid =
              result.kind === 'success' &&
              result.list.some((item) =>
                item.vod_name.toLowerCase().includes(keyword.toLowerCase())
              );
            completedSources++;
            send({
              type:
                result.kind === 'failure' ? 'source_error' : 'source_result',
              source: site.key,
              status:
                result.kind === 'failure'
                  ? 'invalid'
                  : valid
                  ? 'valid'
                  : 'no_results',
              reason: result.sample.outcome,
              elapsedMs: result.sample.elapsedMs,
              httpStatus: result.sample.status,
            });
          })
        );
        if (!stop.signal.aborted) {
          const saved = await health.commit();
          send({
            type: 'complete',
            completedSources,
            healthSaved: saved === true,
          });
        }
      } finally {
        request.signal.removeEventListener('abort', abort);
        if (!stop.signal.aborted) controller.close();
      }
    },
    cancel: abort,
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'private, no-store',
    },
  });
}

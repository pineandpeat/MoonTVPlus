import { type NextRequest, NextResponse } from 'next/server';

import { getConfig } from '@/lib/config';
import { getSourceHealthReport } from '@/lib/source-health';

import { checkSourceAdmin } from '../access';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const denied = await checkSourceAdmin(request);
  if (denied) return denied;
  const sites = (await getConfig()).SourceConfig.filter(
    (site) => !site.disabled
  );
  return NextResponse.json(await getSourceHealthReport(sites), {
    headers: { 'Cache-Control': 'private, no-store' },
  });
}

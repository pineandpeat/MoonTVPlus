import { type NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { db } from '@/lib/db';

export async function checkSourceAdmin(request: NextRequest) {
  const username = getAuthInfoFromCookie(request)?.username;
  if (!username)
    return NextResponse.json({ error: '请先登录' }, { status: 401 });
  if (username === process.env.USERNAME) return null;
  const user = await db.getUserInfoV2(username);
  return user?.role === 'admin' && !user.banned
    ? null
    : NextResponse.json({ error: '权限不足' }, { status: 403 });
}

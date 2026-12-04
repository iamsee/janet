import { NextRequest, NextResponse } from 'next/server';
import { requireSessionUser } from '@/lib/logto';
import type { UserWordPatch } from '@/server/services/words';
import { normalizeWordParam, removeUserWord, updateUserWord } from '@/server/services/words';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ word: string }> }
) {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;

  const { word } = await context.params;
  const body = (await request.json()) as UserWordPatch;
  await updateUserWord(auth.user.userId, normalizeWordParam(word), body);
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ word: string }> }
) {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;

  const { word } = await context.params;
  await removeUserWord(auth.user.userId, normalizeWordParam(word));
  return NextResponse.json({ ok: true });
}

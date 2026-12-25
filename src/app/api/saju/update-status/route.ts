import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import { createAdminClient } from '@/utils/supabase/admin';
import {
  isClientAllowedReadingStatus,
  isPrivilegedReadingStatus,
} from '@/lib/saju/reading-status-policy';

export async function POST(req: NextRequest) {
  const supabase = await createClient();

  // 인증 확인
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { readingId, status } = await req.json();

  if (!readingId || !status) {
    return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
  }

  if (isPrivilegedReadingStatus(status)) {
    return NextResponse.json({ error: 'Forbidden status transition' }, { status: 403 });
  }

  if (!isClientAllowedReadingStatus(status)) {
    return NextResponse.json({ error: 'Invalid status transition' }, { status: 400 });
  }

  // status는 사용자 권한으로 바꿀 수 없어 서버 권한으로 저장한다. 결제한 리포트는 건드리지 않는다.
  const { data: updatedReading, error } = await createAdminClient()
    .from('saju_readings')
    .update({ status: status, updated_at: new Date().toISOString() })
    .eq('id', readingId)
    .eq('user_id', user.id)
    .in('status', ['pending', 'preview', 'failed'])
    .select('id')
    .maybeSingle();

  if (error) {
    return NextResponse.json({ error: 'Failed to update status' }, { status: 500 });
  }

  if (!updatedReading) {
    return NextResponse.json({ error: 'Reading not found' }, { status: 404 });
  }

  return NextResponse.json({ ok: true });
}

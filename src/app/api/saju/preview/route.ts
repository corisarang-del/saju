import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import { createAdminClient } from '@/utils/supabase/admin';
import { isPrivilegedReadingStatus } from '@/lib/saju/reading-status-policy';
import { analyzeSaju } from '@/lib/saju/calculator';
import { generatePreview } from '@/lib/saju/ai/analyzer';
import { safeJson } from '@/lib/http/safe-json';
import type { Gender } from '@/types/saju';

export async function POST(req: NextRequest) {
  try {
    const parsed = await safeJson<{ readingId?: unknown }>(req, {
      source: 'saju/preview',
    });
    if (!parsed.ok) return parsed.response;

    const readingId = typeof parsed.data.readingId === 'string'
      ? parsed.data.readingId.trim()
      : '';

    if (!readingId) {
      return NextResponse.json(
        { error: 'readingId is required' },
        { status: 400 },
      );
    }

    const supabase = await createClient();

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // reading 조회
    const { data: reading, error: readError } = await supabase
      .from('saju_readings')
      .select('*')
      .eq('id', readingId)
      .eq("user_id", user.id)
      .single();

    if (readError || !reading) {
      return NextResponse.json(
        { error: 'Reading not found' },
        { status: 404 },
      );
    }

    // 결제한 리포트의 상태를 미리보기로 되돌리지 않는다.
    if (isPrivilegedReadingStatus(reading.status)) {
      return NextResponse.json(
        { error: 'Report already paid' },
        { status: 409 },
      );
    }

    // 만세력 계산
    const { pillars, elements } = analyzeSaju({
      year: reading.birth_year,
      month: reading.birth_month,
      day: reading.birth_day,
      hour: reading.birth_hour ?? undefined,
      minute: reading.birth_minute,
      isLunar: reading.is_lunar,
      isLeapMonth: reading.is_leap_month,
    });

    // AI 미리보기 생성
    const previewText = await generatePreview({
      pillars,
      elements,
      gender: reading.gender as Gender,
    });

    // DB 업데이트
    const { error: updateError } = await createAdminClient()
      .from('saju_readings')
      .update({
        four_pillars: pillars.toObject(),
        five_elements: elements,
        preview_summary: previewText,
        status: 'preview',
        updated_at: new Date().toISOString(),
      })
      .eq('id', readingId)
      .eq("user_id", user.id)
      .in('status', ['pending', 'preview', 'failed']);

    if (updateError) {
      return NextResponse.json(
        { error: 'Failed to update reading' },
        { status: 500 },
      );
    }

    return NextResponse.json({
      pillars: pillars.toObject(),
      elements,
      previewText,
    });
  } catch (error) {
    console.error('[saju/preview] Error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    );
  }
}

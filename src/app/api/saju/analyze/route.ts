import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import { createAdminClient } from '@/utils/supabase/admin';
import { refundFailedReport, STALE_REPORT_SECONDS } from '@/lib/saju/report-refund';
import { generateFullAnalysis } from '@/lib/saju/ai/analyzer';
import { generateAdvancedSajuContext } from '@/lib/saju/advanced-analysis';
import { safeJson } from '@/lib/http/safe-json';
import type { FourPillarsDetail } from 'manseryeok';
import type {
  FiveElementDistribution,
  Gender,
  ConcernType,
} from '@/types/saju';

export async function POST(req: NextRequest) {
  let readingIdForFailure: string | null = null;
  let userIdForFailure: string | null = null;
  let generationStarted = false;

  try {
    const parsed = await safeJson<{ readingId?: unknown }>(req, {
      source: 'saju/analyze',
    });
    if (!parsed.ok) return parsed.response;

    const readingId = typeof parsed.data.readingId === 'string'
      ? parsed.data.readingId.trim()
      : '';
    readingIdForFailure = readingId || null;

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
    userIdForFailure = user.id;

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

    // 서버가 끊겨 generating에 멈춘 리포트는 별을 돌려준다.
    if (reading.status === 'generating') {
      const refunded = await refundFailedReport({
        userId: user.id,
        readingId,
        reason: 'stale_report',
        staleSeconds: STALE_REPORT_SECONDS,
      });
      if (refunded > 0) {
        return NextResponse.json({ error: 'Analysis failed', refunded }, { status: 409 });
      }
    }

    // 결제 확인
    if (reading.status !== 'paid') {
      return NextResponse.json(
        { error: 'Payment required. Current status: ' + reading.status },
        { status: 403 },
      );
    }

    // 사주 데이터 확인
    if (!reading.four_pillars || !reading.five_elements) {
      const refunded = await refundFailedReport({
        userId: user.id,
        readingId,
        reason: 'missing_saju_data',
      });
      return NextResponse.json(
        { error: 'Saju data not found. Run preview first.', refunded },
        { status: 400 },
      );
    }

    // 결제 상태와 분석 결과는 사용자 권한으로 바꿀 수 없어 서버 권한으로 저장한다.
    const adminSupabase = createAdminClient();

    // paid 상태에서만 generating으로 전환해 중복 생성 요청을 막는다.
    const { data: generatingReading, error: statusError } = await adminSupabase
      .from('saju_readings')
      .update({ status: 'generating', updated_at: new Date().toISOString() })
      .eq('id', readingId)
      .eq("user_id", user.id)
      .eq('status', 'paid')
      .select('id')
      .maybeSingle();

    if (statusError) {
      return NextResponse.json(
        { error: 'Failed to update status' },
        { status: 500 },
      );
    }

    if (!generatingReading) {
      return NextResponse.json(
        { error: 'Analysis is already generating or no longer payable' },
        { status: 409 },
      );
    }

    generationStarted = true;

    const currentYear = new Date().getFullYear();

    // 자미두수 + 별자리 고급 분석 데이터 계산
    let advancedContext = '';
    try {
      advancedContext = await generateAdvancedSajuContext(
        reading.birth_year,
        reading.birth_month,
        reading.birth_day,
        reading.birth_hour,
        reading.gender as 'male' | 'female',
      );
    } catch {
      // 고급 분석 실패 시 기본 데이터만 사용
    }

    // AI 전체 분석 생성
    const analysis = await generateFullAnalysis({
      name: reading.name,
      gender: reading.gender as Gender,
      birthYear: reading.birth_year,
      birthMonth: reading.birth_month,
      birthDay: reading.birth_day,
      birthHour: reading.birth_hour,
      pillars: reading.four_pillars as unknown as FourPillarsDetail,
      elements: reading.five_elements as FiveElementDistribution,
      concerns: (reading.concerns ?? []) as ConcernType[],
      currentYear,
      advancedContext,
    });

    // DB 업데이트: 분석 결과 저장
    const { data: completedReading, error: updateError } = await adminSupabase
      .from('saju_readings')
      .update({
        full_analysis: analysis as unknown as Record<string, unknown>,
        status: 'completed',
        updated_at: new Date().toISOString(),
      })
      .eq('id', readingId)
      .eq("user_id", user.id)
      .eq('status', 'generating')
      .select('id')
      .maybeSingle();

    if (updateError || !completedReading) {
      const refunded = await refundFailedReport({
        userId: user.id,
        readingId,
        reason: 'analysis_save_failed',
      });

      return NextResponse.json(
        { error: 'Failed to save analysis', refunded },
        { status: 500 },
      );
    }

    return NextResponse.json({ analysis });
  } catch (error) {
    console.error('[saju/analyze] Error:', error);

    // AI 생성 실패 시 별을 돌려주고 status를 failed로 바꾼다.
    const refunded = generationStarted && readingIdForFailure && userIdForFailure
      ? await refundFailedReport({
          userId: userIdForFailure,
          readingId: readingIdForFailure,
          reason: 'analysis_failed',
        })
      : 0;

    return NextResponse.json(
      { error: 'Internal server error', refunded },
      { status: 500 },
    );
  }
}

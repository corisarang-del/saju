'use client';

import { useRef, useEffect, useState, useCallback } from 'react';
import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport, type UIMessage } from 'ai';
import { motion } from 'framer-motion';
import { getCharacter, type CharacterType } from '@/lib/saju/characters';
import ChatBubble from './ChatBubble';
import ChatInput from './ChatInput';
import ChatPaywall from './ChatPaywall';
import CharacterAvatar from './CharacterAvatar';
import BirthInfoCard, { type BirthInfoData } from './BirthInfoCard';
import OhangChart from './OhangChart';
import { createReading } from '@/services/saju/actions';
import { updateReadingMeta } from '@/services/saju/chat-actions';
import {
  getInitialAnalysisPrompt,
  shouldAutoStartInitialAnalysis,
} from '@/lib/saju/initial-analysis';
import { getUserFacingChatErrorMessage } from '@/lib/ai/chat-error-handling';
import { getChatCompletionFailureMessage } from '@/lib/ai/chat-completion-guard';
import {
  getChatMessagePlainText,
  getFinishedAssistantText,
} from '@/lib/ai/chat-finished-message';
import { getFirstConsultationLoadingMessage } from '@/lib/analytics/free-beta-funnel';
import { trackClientEvent } from '@/lib/analytics/client';
import { Link } from '@/i18n/routing';

/** 오행 분포 */
interface FiveElements {
  wood: number;
  fire: number;
  earth: number;
  metal: number;
  water: number;
}

interface ChatRoomProps {
  readingId?: string;
  characterId: CharacterType;
  initialMessages?: UIMessage[];
  starBalance: number;
  needsBirthInfo?: boolean;
  previousBirthInfo?: BirthInfoData;
  fiveElements?: FiveElements;
  isAdmin?: boolean;
}

export default function ChatRoom({
  readingId: initialReadingId,
  characterId,
  initialMessages = [],
  starBalance: initialStarBalance,
  needsBirthInfo = false,
  previousBirthInfo,
  fiveElements,
  isAdmin = false,
}: ChatRoomProps) {
  const character = getCharacter(characterId);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [starBalance, setStarBalance] = useState(initialStarBalance);
  const [readingId] = useState(initialReadingId);
  const [showBirthForm, setShowBirthForm] = useState(needsBirthInfo);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const isExhausted = !isAdmin && starBalance <= 0;
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [showOhang, setShowOhang] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [isFirstConsultationLoading, setIsFirstConsultationLoading] = useState(false);
  const [firstConsultationElapsedMs, setFirstConsultationElapsedMs] = useState(0);
  const activeRequestStartedAtRef = useRef<number | null>(null);
  const activeRequestIsInitialRef = useRef(false);
  const firstConsultationFailureTrackedRef = useRef(false);
  const freeQuotaExhaustedTrackedRef = useRef(false);
  const autoStartKey = readingId ? `monthly-saju:auto-start:${readingId}:${characterId}` : null;

  const getActiveRequestDurationMs = useCallback(() => {
    const startedAt = activeRequestStartedAtRef.current;
    return startedAt ? Date.now() - startedAt : undefined;
  }, []);

  const clearActiveRequest = useCallback(() => {
    activeRequestStartedAtRef.current = null;
    activeRequestIsInitialRef.current = false;
    firstConsultationFailureTrackedRef.current = false;
    setIsFirstConsultationLoading(false);
    setFirstConsultationElapsedMs(0);
  }, []);

  const trackFirstConsultationFailure = useCallback((properties: Record<string, unknown>) => {
    if (!activeRequestIsInitialRef.current || firstConsultationFailureTrackedRef.current) {
      return;
    }

    firstConsultationFailureTrackedRef.current = true;
    trackClientEvent("first_assistant_response_failed", {
      characterId,
      readingId,
      durationMs: getActiveRequestDurationMs(),
      ...properties,
    });
  }, [characterId, getActiveRequestDurationMs, readingId]);

  const handleChatError = useCallback((error?: Error) => {
    if (autoStartKey) {
      window.sessionStorage.removeItem(autoStartKey);
    }
    setChatError(
      error
        ? getUserFacingChatErrorMessage(error)
        : '답변을 완성하지 못했어. 무료 횟수는 차감하지 않았어. 다시 시도해줘.',
    );
  }, [autoStartKey]);

  const fetchSuggestions = async (assistantText: string) => {
    setSuggestions([]);
    setSuggestionsLoading(true);
    try {
      const res = await fetch('/api/saju/suggestions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          characterId,
          characterName: character.name,
          lastAssistantMessage: assistantText,
        }),
      });
      const data = await res.json();
      if (data.suggestions?.length) setSuggestions(data.suggestions);
    } catch {
      // 실패해도 무시
    } finally {
      setSuggestionsLoading(false);
    }
  };

  const { messages, sendMessage, status } = useChat({
    transport: readingId
      ? new DefaultChatTransport({
          api: '/api/saju/chat',
          body: { readingId, characterId },
        })
      : undefined,
    messages: initialMessages,
    onError: (error) => {
      trackFirstConsultationFailure({ reason: error.message || "stream_error" });
      clearActiveRequest();
      handleChatError(error);
    },
    onFinish: ({ message, messages: finishedMessages, isError, finishReason }) => {
      const lastUserMessage = [...finishedMessages].reverse().find((msg) => msg.role === 'user');
      const lastUserText = lastUserMessage ? getChatMessagePlainText(lastUserMessage).trim() : '';
      const assistantText = getFinishedAssistantText({ message, messages: finishedMessages });
      const failureMessage = getChatCompletionFailureMessage({
        assistantText,
        finishReason,
        isError,
        isInitialAnalysis: lastUserText === getInitialAnalysisPrompt(characterId),
      });

      if (failureMessage) {
        trackFirstConsultationFailure({
          reason: failureMessage,
          finishReason,
          isError,
        });
        clearActiveRequest();
        handleChatError(new Error(failureMessage));
        return;
      }

      if (activeRequestIsInitialRef.current) {
        trackClientEvent("first_assistant_response_success", {
          characterId,
          readingId,
          durationMs: getActiveRequestDurationMs(),
          finishReason,
        });
      }
      clearActiveRequest();
      setChatError(null);
      setStarBalance((prev) => Math.max(0, prev - 1));
    },
  });

  const isLoading = status === 'submitted' || status === 'streaming';
  const prevStatusRef = useRef(status);

  const startChatRequest = useCallback((text: string) => {
    const initialPrompt = getInitialAnalysisPrompt(characterId);
    const isInitialAnalysis = messages.length === 0 && text === initialPrompt;

    activeRequestStartedAtRef.current = Date.now();
    activeRequestIsInitialRef.current = isInitialAnalysis;
    firstConsultationFailureTrackedRef.current = false;
    setIsFirstConsultationLoading(isInitialAnalysis);
    setFirstConsultationElapsedMs(0);

    trackClientEvent(isInitialAnalysis ? "free_chat_started" : "follow_up_question_sent", {
      characterId,
      readingId,
    });

    return sendMessage({ text });
  }, [characterId, messages.length, readingId, sendMessage]);

  const handleSendFailure = useCallback((error?: Error) => {
    trackFirstConsultationFailure({ reason: error?.message || "send_message_failed" });
    clearActiveRequest();
    handleChatError(error);
  }, [clearActiveRequest, handleChatError, trackFirstConsultationFailure]);

  // status가 streaming/submitted → ready로 변할 때 추천 질문 생성
  useEffect(() => {
    const wasLoading = prevStatusRef.current === 'streaming' || prevStatusRef.current === 'submitted';
    prevStatusRef.current = status;

    if (wasLoading && status === 'ready' && messages.length > 0) {
      const lastMsg = messages[messages.length - 1];
      if (lastMsg?.role === 'assistant') {
        const text = lastMsg.parts
          .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
          .map((p) => p.text)
          .join('');
        if (text) {
          const timer = window.setTimeout(() => {
            void fetchSuggestions(text);
          }, 0);
          return () => window.clearTimeout(timer);
        }
      }
    }
  }, [status, messages]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!isLoading || !isFirstConsultationLoading) return;

    const updateElapsed = () => {
      setFirstConsultationElapsedMs(getActiveRequestDurationMs() ?? 0);
    };
    updateElapsed();

    const timer = window.setInterval(updateElapsed, 1000);
    return () => window.clearInterval(timer);
  }, [getActiveRequestDurationMs, isFirstConsultationLoading, isLoading]);

  useEffect(() => {
    if (!isExhausted || freeQuotaExhaustedTrackedRef.current) return;

    freeQuotaExhaustedTrackedRef.current = true;
    trackClientEvent("free_quota_exhausted", {
      characterId,
      readingId,
      starBalance,
    });
  }, [characterId, isExhausted, readingId, starBalance]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    }
  }, [messages, isLoading, showBirthForm, isAnalyzing]);

  useEffect(() => {
    const alreadyStarted = autoStartKey
      ? window.sessionStorage.getItem(autoStartKey) === '1'
      : false;

    if (!shouldAutoStartInitialAnalysis({
      readingId,
      messageCount: messages.length,
      needsBirthInfo: showBirthForm,
      isAnalyzing,
      isLoading,
      isExhausted,
      alreadyStarted,
    })) {
      return;
    }

    if (autoStartKey) {
      window.sessionStorage.setItem(autoStartKey, '1');
    }
    const timer = window.setTimeout(() => {
      void startChatRequest(getInitialAnalysisPrompt(characterId)).catch(handleSendFailure);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [
    autoStartKey,
    characterId,
    handleSendFailure,
    isAnalyzing,
    isExhausted,
    isLoading,
    messages.length,
    readingId,
    showBirthForm,
    startChatRequest,
  ]);

  const handleSubmit = (value: string) => {
    if (!readingId || isExhausted || isLoading) return;
    setSuggestions([]);
    setChatError(null);
    void startChatRequest(value).catch(handleSendFailure);
  };

  const retryInitialAnalysis = () => {
    if (!readingId || isExhausted || isLoading) return;
    if (autoStartKey) {
      window.sessionStorage.removeItem(autoStartKey);
    }
    setChatError(null);
    void startChatRequest(getInitialAnalysisPrompt(characterId)).catch(handleSendFailure);
  };

  const handleBirthInfoComplete = (newReadingId: string) => {
    setShowBirthForm(false);
    setIsAnalyzing(true);
    setTimeout(() => {
      window.location.href = `${window.location.pathname}?r=${newReadingId}`;
    }, 1500);
  };

  const [isCreatingFromPrevious, setIsCreatingFromPrevious] = useState(false);
  const handleUsePrevious = async () => {
    if (!previousBirthInfo || isCreatingFromPrevious) return;
    setIsCreatingFromPrevious(true);
    try {
      const { data, error } = await createReading({
        name: previousBirthInfo.name,
        gender: previousBirthInfo.gender,
        birthYear: previousBirthInfo.birthYear,
        birthMonth: previousBirthInfo.birthMonth,
        birthDay: previousBirthInfo.birthDay,
        birthHour: previousBirthInfo.birthHour,
        birthMinute: 0,
        isLunar: previousBirthInfo.isLunar,
        isLeapMonth: previousBirthInfo.isLeapMonth,
        concerns: ['other'],
      });
      if (error || !data) return;
      await updateReadingMeta(data.id, { birthCity: previousBirthInfo.birthCity, characterId });
      handleBirthInfoComplete(data.id);
    } catch {
      setIsCreatingFromPrevious(false);
    }
  };

  return (
    <div className="flex flex-col h-[calc(100dvh-48px)] bg-[#0a0a0f]">
      {/* 헤더 */}
      <div className="sticky top-0 z-10 bg-[#0e0e15] border-b border-[#2a2a3a] px-3 sm:px-4 py-3 flex items-center gap-2 sm:gap-3">
        <Link href="/" className="flex-shrink-0 text-gray-400 hover:text-gray-200 transition-colors p-1 -ml-1">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="15 18 9 12 15 6" />
          </svg>
        </Link>
        <CharacterAvatar characterId={characterId} size="md" />
        <div className="flex-1 min-w-0">
          <h2 className="text-sm font-semibold text-gray-100 truncate">
            {character.name}
          </h2>
          <p className="text-xs text-gray-500">{character.title}</p>
        </div>
        {/* 오행 그래프 버튼 */}
        {readingId && !showBirthForm && fiveElements && (
          <button
            onClick={() => setShowOhang(v => !v)}
            className={`flex-shrink-0 transition-colors p-1.5 rounded-lg ${
              showOhang ? 'text-purple-400 bg-purple-500/10' : 'text-gray-400 hover:text-gray-200 hover:bg-[#1e1e2a]'
            }`}
            title="오행 분포"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="20" x2="18" y2="10" />
              <line x1="12" y1="20" x2="12" y2="4" />
              <line x1="6" y1="20" x2="6" y2="14" />
            </svg>
          </button>
        )}
        {/* 새 대화 버튼 */}
        {readingId && !showBirthForm && (
          <button
            onClick={() => {
              window.location.href = `/ko/chat/${characterId}?new=true`;
            }}
            className="flex-shrink-0 text-[11px] font-medium text-gray-400 hover:text-gray-200 transition-colors px-2.5 py-1.5 rounded-lg hover:bg-[#1e1e2a]"
          >
            새대화
          </button>
        )}
      </div>

      {/* 오행 그래프 */}
      {fiveElements && (
        <OhangChart
          fiveElements={fiveElements}
          isVisible={showOhang}
          onClose={() => setShowOhang(false)}
        />
      )}

      {/* 메시지 영역 */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-3 sm:px-4 py-4">
        <div className="flex flex-col gap-3 max-w-2xl mx-auto">
          {/* 사주 정보 입력 카드 (첫 유저) */}
          {showBirthForm && (
            <>
              {/* 캐릭터 인사 메시지 */}
              <div className="flex gap-2 items-end">
                <CharacterAvatar characterId={characterId} size="sm" />
                <div
                  className="rounded-2xl rounded-bl-md px-4 py-3 text-sm leading-relaxed max-w-[80%]"
                  style={{ backgroundColor: '#1e1e2a', color: '#e2e8f0' }}
                >
                  {characterId === 'charon_m' ? (
                    <>흠.. 나 <strong>{character.name}</strong>인데. 사주 한번 봐줄까? 아래 정보 좀 알려줘.</>
                  ) : characterId === 'charon_f' ? (
                    <>안녕하세요! <strong>{character.name}</strong>이에요. 두 분의 궁합을 봐드릴게요. 먼저 아래 정보를 알려주세요.</>
                  ) : characterId === 'minjun' ? (
                    <>반가워. 나 <strong>{character.name}</strong>인데, 네 사주에서 돈 흐름을 차분히 봐줄게. 아래 정보부터 알려줘.</>
                  ) : characterId === 'jian' ? (
                    <>안녕하세요, <strong>{character.name}</strong>이에요. 그 사람과의 인연.. 제가 한번 봐드릴게요. 먼저 아래 정보를 알려주세요.</>
                  ) : characterId === 'seojun' ? (
                    <>반가워. 나 <strong>{character.name}</strong>인데, 네 커리어 흐름을 현실적으로 봐줄게. 아래 정보부터 알려줘.</>
                  ) : characterId === 'doyun' ? (
                    <>반가워. 나 <strong>{character.name}</strong>인데, 사업과 창업 시기를 같이 봐줄게. 아래 정보부터 알려줘.</>
                  ) : (
                    <>안녕하세요, <strong>{character.name}</strong>이에요. 이번 달 흐름과 준비할 시기를 차분히 봐드릴게요. 먼저 아래 정보를 알려주세요.</>
                  )}
                </div>
              </div>

              {/* 기존 사주정보 사용 버튼 */}
              {previousBirthInfo && (
                <motion.div
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.25, delay: 0.2 }}
                  className="ml-2 sm:ml-10 max-w-sm"
                >
                  <button
                    onClick={handleUsePrevious}
                    disabled={isCreatingFromPrevious}
                    className="w-full bg-[#13131a] border border-purple-500/30 rounded-2xl p-4 text-left hover:border-purple-500/60 transition-colors group disabled:opacity-60"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-purple-500/15 flex items-center justify-center flex-shrink-0">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#a78bfa" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                          <circle cx="8.5" cy="7" r="4" />
                          <polyline points="17 11 19 13 23 9" />
                        </svg>
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold text-gray-200">기존 정보로 바로 시작</p>
                        <p className="text-xs text-gray-500 mt-0.5 truncate">
                          {previousBirthInfo.name} · {previousBirthInfo.birthYear}.{previousBirthInfo.birthMonth}.{previousBirthInfo.birthDay}
                        </p>
                      </div>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#6b7280" strokeWidth="2" className="flex-shrink-0 group-hover:stroke-purple-400 transition-colors">
                        <polyline points="9 18 15 12 9 6" />
                      </svg>
                    </div>
                  </button>
                </motion.div>
              )}

              {/* 또는 구분선 */}
              {previousBirthInfo && (
                <div className="ml-2 sm:ml-10 max-w-sm flex items-center gap-3 px-1">
                  <div className="flex-1 h-px bg-[#2a2a3a]" />
                  <span className="text-[11px] text-gray-600">또는 새로 입력</span>
                  <div className="flex-1 h-px bg-[#2a2a3a]" />
                </div>
              )}

              {/* 입력 카드 */}
              <BirthInfoCard
                characterId={characterId}
                onComplete={handleBirthInfoComplete}
              />
            </>
          )}

          {/* 분석 중 상태 */}
          {isAnalyzing && (
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              className="flex flex-col items-center py-12 gap-4"
            >
              <div className="relative">
                <CharacterAvatar characterId={characterId} size="lg" />
                <div className="absolute -bottom-1 -right-1 w-5 h-5 bg-purple-500 rounded-full border-2 border-[#0a0a0f] animate-pulse" />
              </div>
              <div className="text-center">
                <p className="text-sm font-semibold text-gray-200">
                  {character.name}이(가) 사주를 분석하고 있어요
                </p>
                <div className="flex items-center justify-center gap-1 mt-2">
                  <span className="w-1.5 h-1.5 bg-purple-400 rounded-full animate-bounce [animation-delay:0ms]" />
                  <span className="w-1.5 h-1.5 bg-purple-400 rounded-full animate-bounce [animation-delay:150ms]" />
                  <span className="w-1.5 h-1.5 bg-purple-400 rounded-full animate-bounce [animation-delay:300ms]" />
                </div>
              </div>
            </motion.div>
          )}

          {/* 사주 정보 저장 완료 후, 대화 시작 전 캐릭터 대기 메시지 */}
          {!showBirthForm && !isAnalyzing && messages.length === 0 && readingId && (
            <div className="flex gap-2 items-end">
              <CharacterAvatar characterId={characterId} size="sm" />
              <div
                className="rounded-2xl rounded-bl-md px-4 py-3 text-sm leading-relaxed max-w-[80%]"
                style={{ backgroundColor: '#1e1e2a', color: '#e2e8f0' }}
              >
                {characterId === 'charon_m' ? (
                  <>사주 확인했어. 궁금한 거 있으면 물어봐.</>
                ) : characterId === 'charon_f' ? (
                  <>사주 확인했어요. 오늘 관계 흐름이든 그 사람과의 궁합이든 편하게 물어봐 주세요.</>
                ) : characterId === 'minjun' ? (
                  <>좋아, 사주 봤어. 뭐가 궁금해?</>
                ) : characterId === 'haeun' ? (
                  <>사주 확인했어요. 이번 달 흐름이나 중요한 결정을 앞둔 시기를 편하게 물어봐 주세요.</>
                ) : characterId === 'jian' ? (
                  <>사주 확인했어요. 궁금한 점 있으시면 편하게 말씀해 주세요.</>
                ) : characterId === 'seojun' ? (
                  <>사주 확인했어. 뭐가 궁금해?</>
                ) : characterId === 'doyun' ? (
                  <>사주 봤어. 궁금한 거 물어봐.</>
                ) : (
                  <>사주 확인했어요. 궁금하신 점을 물어봐 주세요.</>
                )}
              </div>
            </div>
          )}

          {chatError && !isLoading && (
            <div className="ml-2 sm:ml-10 max-w-sm rounded-2xl border border-red-500/25 bg-red-500/10 px-4 py-3">
              <p className="text-sm font-medium text-red-200">{chatError}</p>
              <p className="mt-1 text-xs leading-relaxed text-red-200/70">
                네 사주 정보는 저장돼 있어. 다시 누르면 같은 정보로 분석을 재시도할게.
              </p>
              <button
                type="button"
                onClick={retryInitialAnalysis}
                className="mt-3 rounded-xl bg-red-500/20 px-3 py-2 text-xs font-semibold text-red-100 transition-colors hover:bg-red-500/30 active:scale-[0.98]"
              >
                다시 분석하기
              </button>
            </div>
          )}

          {/* 채팅 메시지 */}
          {messages.map((msg, idx) => (
            <ChatBubble
              key={msg.id}
              message={msg}
              character={character}
              isLast={idx === messages.length - 1 && !isLoading}
              suggestions={idx === messages.length - 1 ? suggestions : undefined}
              suggestionsLoading={idx === messages.length - 1 ? suggestionsLoading : undefined}
              onSuggestionClick={(text) => handleSubmit(text)}
            />
          ))}

          {/* 타이핑 인디케이터 */}
          {isLoading && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="flex gap-2 items-end"
            >
              <CharacterAvatar characterId={characterId} size="sm" />
              <div
                className="rounded-2xl rounded-bl-md px-4 py-3 bg-[#1e1e2a]"
              >
                <div className="flex gap-1">
                  <span className="w-1.5 h-1.5 bg-purple-400 rounded-full animate-bounce [animation-delay:0ms]" />
                  <span className="w-1.5 h-1.5 bg-purple-400 rounded-full animate-bounce [animation-delay:150ms]" />
                  <span className="w-1.5 h-1.5 bg-purple-400 rounded-full animate-bounce [animation-delay:300ms]" />
                </div>
                {isFirstConsultationLoading && (
                  <p className="mt-2 max-w-[260px] text-xs leading-relaxed text-gray-300">
                    {getFirstConsultationLoadingMessage(firstConsultationElapsedMs)}
                  </p>
                )}
              </div>
            </motion.div>
          )}

          {/* 페이월 */}
          {readingId && isExhausted && !isLoading && (
            <ChatPaywall
              characterId={characterId}
              readingId={readingId}
              onPaymentComplete={() => window.location.reload()}
            />
          )}
        </div>
      </div>

      {/* 입력창 */}
      <ChatInput
        onSubmit={handleSubmit}
        disabled={showBirthForm || !readingId || isExhausted || isLoading}
      />
    </div>
  );
}

"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import KakaoScript from "@/components/shared/KakaoScript";

interface ShareCardProps {
  name: string;
}

export default function ShareCard({ name }: ShareCardProps) {
  const [copied, setCopied] = useState(false);

  // 결과 페이지는 본인만 열 수 있으므로 친구에게는 누구나 볼 수 있는 첫 화면을 보낸다.
  const shareUrl = typeof window !== "undefined" ? window.location.origin : "";

  const shareText = `${name}님이 월간사주에서 사주를 봤어요. 나도 확인해보세요!`;

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // fallback
    }
  };

  const handleKakaoShare = () => {
    if (window.Kakao?.isInitialized()) {
      window.Kakao.Share.sendDefault({
        objectType: "feed",
        content: {
          title: "월간사주 - AI 사주분석",
          description: shareText,
          imageUrl: `${window.location.origin}/og-image.png`,
          link: {
            mobileWebUrl: shareUrl,
            webUrl: shareUrl,
          },
        },
        buttons: [
          {
            title: "나도 확인하기",
            link: {
              mobileWebUrl: shareUrl,
              webUrl: shareUrl,
            },
          },
        ],
      });
    } else {
      handleCopyLink();
    }
  };

  const handleNativeShare = async () => {
    if (typeof navigator !== "undefined" && navigator.share) {
      try {
        await navigator.share({
          title: "월간사주 - AI 사주분석",
          text: shareText,
          url: shareUrl,
        });
      } catch {
        // 사용자가 공유 취소
      }
    } else {
      handleCopyLink();
    }
  };

  return (
    <div className="bg-white rounded-2xl p-6 shadow-sm border border-gray-100">
      <KakaoScript />
      <h3 className="text-base font-semibold text-[#191F28] mb-3">
        친구에게 공유하기
      </h3>
      <p className="text-sm text-[#8B95A1] mb-4">
        친구에게 월간사주를 소개해보세요. 내 결과는 공개되지 않아요.
      </p>
      <div className="flex gap-2">
        <Button
          onClick={handleNativeShare}
          variant="outline"
          className="flex-1 h-10 rounded-xl text-sm font-medium border-gray-200"
        >
          <svg
            className="w-4 h-4 mr-1.5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
            <polyline points="16 6 12 2 8 6" />
            <line x1="12" y1="2" x2="12" y2="15" />
          </svg>
          공유
        </Button>
        <Button
          onClick={handleCopyLink}
          variant="outline"
          className="flex-1 h-10 rounded-xl text-sm font-medium border-gray-200"
        >
          {copied ? "복사됨" : "링크 복사"}
        </Button>
        <Button
          onClick={handleKakaoShare}
          className="flex-1 h-10 rounded-xl text-sm font-medium bg-[#FEE500] hover:bg-[#FADA0A] text-[#3C1E1E]"
        >
          카카오톡
        </Button>
      </div>
    </div>
  );
}

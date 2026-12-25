import { beforeEach, describe, expect, it, vi } from "vitest";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";

const state = vi.hoisted(() => ({
  background: [] as Promise<unknown>[],
  rpc: [] as string[],
  messages: [] as { role: string; content: string }[],
  parts: [] as unknown[],
}));

vi.mock("next/server", () => ({ after: (task: Promise<unknown>) => { state.background.push(task); } }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ success: true }) }));
vi.mock("@/lib/ai/model", () => ({
  getVercelOidcTokenFromRequest: () => null,
  getChatModel: () => new MockLanguageModelV3({
    doStream: async () => ({
      stream: simulateReadableStream({ chunks: state.parts as never[], chunkDelayInMs: 5 }),
    }),
  }),
}));
vi.mock("@/utils/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async (name: string) => {
      state.rpc.push(name);
      return { data: name === "reserve_chat_star" ? [{ balance_after: 9 }] : true, error: null };
    },
  }),
}));
vi.mock("@/utils/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "user" } } }) },
    from: (table: string) => {
      const query: Record<string, unknown> = {};
      for (const method of ["select", "eq", "order", "limit", "update"]) query[method] = () => query;
      query.insert = (row: { role: string; content: string }) => {
        if (table === "saju_chat_messages") state.messages.push(row);
        return query;
      };
      query.maybeSingle = async () => ({ data: null, error: null });
      query.single = async () => ({ data: table === "saju_readings" ? READING : { id: "message" }, error: null });
      query.then = (resolve: (value: unknown) => unknown) => resolve({ data: [], error: null });
      return query;
    },
  }),
}));

const pillar = { heavenlyStem: "경", earthlyBranch: "오" };
const READING = {
  id: "reading", name: "홍길동", gender: "male", birth_year: 1990, birth_month: 5, birth_day: 5, birth_hour: 9,
  is_lunar: false, is_leap_month: false, chat_used: 1, concerns: ["career"],
  four_pillars: { year: pillar, month: pillar, day: pillar, hour: pillar },
  five_elements: { wood: 0, fire: 4, earth: 0, metal: 4, water: 0 },
};
const ANSWER = "이번 달에는 새로운 일을 벌이기보다 지금 하는 일을 차분히 마무리하는 편이 좋아.";
const text = [
  { type: "stream-start", warnings: [] },
  { type: "text-start", id: "1" },
  { type: "text-delta", id: "1", delta: ANSWER },
  { type: "text-end", id: "1" },
];
const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

import { POST } from "./route";

async function askThenLeave() {
  const response = await POST(new Request("http://localhost/api/saju/chat", {
    method: "POST",
    body: JSON.stringify({
      readingId: "reading",
      characterId: "charon_m",
      messages: [
        { role: "user", content: "올해 어때?" },
        { role: "assistant", content: "차분한 해야." },
        { role: "user", content: "이번 달은?" },
      ],
    }),
  }));
  expect(response.status).toBe(200);
  await response.body!.cancel();
  await Promise.all(state.background);
  await new Promise((resolve) => setTimeout(resolve, 100));
}

describe("chat_when_the_user_leaves_mid_answer", () => {
  beforeEach(() => {
    for (const list of [state.background, state.rpc, state.messages]) list.length = 0;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("still_saves_the_answer_and_releases_the_lock", async () => {
    state.parts = [...text, { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage }];
    await askThenLeave();

    expect(state.messages.map((message) => message.content)).toEqual(["이번 달은?", ANSWER]);
    expect(state.rpc).toEqual(["acquire_chat_generation_lock", "reserve_chat_star", "release_chat_generation_lock"]);
  });

  it("still_refunds_the_star_when_the_provider_fails", async () => {
    state.parts = [...text.slice(0, 2), { type: "error", error: new Error("provider down") }];
    await askThenLeave();

    expect(state.messages).toEqual([]);
    expect(state.rpc).toEqual([
      "acquire_chat_generation_lock", "reserve_chat_star", "refund_chat_star", "release_chat_generation_lock",
    ]);
  });
});

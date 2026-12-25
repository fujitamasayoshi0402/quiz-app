import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RankingView } from "@/lib/api/generated/model";
import { RankingBoard } from "./ranking-board";

const ranking = vi.hoisted(() => ({ data: undefined as RankingView | undefined, isPending: false, isError: false }));
const mutation = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false, isError: false, error: null }));
vi.mock("@/lib/api/generated/endpoints", () => ({
  getGetRankingQueryKey: (slug: string) => [`/api/t/${slug}/play/ranking`],
  useGetRanking: () => ranking,
  useLeaveRanking: () => mutation,
  useParticipateInRanking: () => mutation,
}));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));

const view = (me: RankingView["me"]): RankingView => ({ period: "30d", entries: [], me });

describe("ランキングへの参加", () => {
  beforeEach(() => {
    ranking.data = view({ name: null, entry: null, canParticipate: true });
  });

  it("参加していなければ、名前を決めて参加する欄を出す", () => {
    const html = renderToStaticMarkup(<RankingBoard slug="mine" />);
    expect(html).toContain("ランキングに参加する");
    expect(html).toContain("参加する");
  });

  it("共有のアカウント（デモ）では、参加の欄の代わりに参加できない理由を出す（DEV-254）", () => {
    ranking.data = view({ name: null, entry: null, canParticipate: false });

    const html = renderToStaticMarkup(<RankingBoard slug="demo" />);

    expect(html).toContain("ランキングには参加できません");
    expect(html).toContain("自分のアカウントを作ってログインしてください");
    expect(html).not.toContain("ランキングに出す名前");
  });
});

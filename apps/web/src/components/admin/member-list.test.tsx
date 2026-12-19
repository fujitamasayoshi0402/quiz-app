import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemberList } from "./member-list";

const state = vi.hoisted(() => ({
  viewing: false,
  members: {
    isPending: false,
    isError: false,
    error: null as unknown,
    data: [
      {
        userId: "00000000-0000-0000-0000-000000000001",
        displayName: "管理者ユーザー",
        email: "admin@example.com",
        role: "admin",
        joinedAt: "2026-11-01T00:00:00Z",
        me: true,
      },
      {
        userId: "00000000-0000-0000-0000-000000000002",
        displayName: "一般参加者",
        email: "member@example.com",
        role: "member",
        joinedAt: "2026-11-02T00:00:00Z",
        me: false,
      },
    ],
  },
}));

vi.mock("@/components/admin/admin-guard", () => ({ useViewing: () => state.viewing }));
vi.mock("@/lib/admin/invalidate", () => ({ useInvalidateTenant: () => vi.fn() }));
vi.mock("@/lib/api/generated/endpoints", () => ({
  useListTenantMembers: () => state.members,
  useRemoveTenantMember: () => ({ isPending: false, isError: false, error: null, mutate: vi.fn() }),
}));

describe("所属しているメンバー一覧", () => {
  beforeEach(() => {
    state.viewing = false;
    state.members.isPending = false;
    state.members.isError = false;
  });

  it("自分自身には外すボタンを出さず、他のメンバーには外すボタンを出す", () => {
    const html = renderToStaticMarkup(<MemberList slug="demo" />);
    expect(html).toContain("管理者ユーザー");
    expect(html).toContain("あなた");
    expect(html).not.toContain('aria-label="管理者ユーザー を外す"');
    expect(html).toContain("一般参加者");
    expect(html).toContain('aria-label="一般参加者 を外す"');
  });

  it("見学中はメンバー一覧の代わりに理由を出す", () => {
    state.viewing = true;
    const html = renderToStaticMarkup(<MemberList slug="demo" />);
    expect(html).toContain("見学では表示できません");
    expect(html).not.toContain("admin@example.com");
  });
});

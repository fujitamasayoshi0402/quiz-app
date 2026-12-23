import { describe, expect, it } from "vitest";
import { parseStored, serializeStored, STORED_MAX_AGE_MS, STORED_VERSION, storedKeyOf } from "./stored-queries";

const tenants = [{ slug: "demo", name: "デモ", role: "member" }];
const categories = [
  {
    id: "7b0f3c1e-2a4d-4c5b-8e6f-1a2b3c4d5e6f",
    name: "一般常識",
    description: null,
    coverFigureId: null,
    quizCount: 10,
    difficulties: [{ id: "8c1f3c1e-2a4d-4c5b-8e6f-1a2b3c4d5e6f", name: "初級", level: 1, quizCount: 10 }],
  },
];
const now = 1_800_000_000_000;

describe("storedKeyOf", () => {
  // 生成されたフックの鍵（getListMyTenantsQueryKey など）と同じ形。生成物は端末の部品を読み込むため、ここでは使わない
  it("所属するテナントと、出題できるカテゴリの一覧を置く", () => {
    expect(storedKeyOf(["/api/me/tenants"])).toBe("/api/me/tenants");
    expect(storedKeyOf(["/api/t/demo/play/categories"])).toBe("/api/t/demo/play/categories");
  });

  it("挑戦や履歴のように、操作で変わるものは置かない", () => {
    expect(storedKeyOf(["/api/t/demo/play/attempts/current"])).toBeNull();
    expect(storedKeyOf(["/api/t/demo/history"])).toBeNull();
    expect(storedKeyOf(["/api/t/demo/admin/categories"])).toBeNull();
  });

  it("条件の付いた鍵は置かない", () => {
    expect(storedKeyOf(["/api/me/tenants", { page: 2 }])).toBeNull();
  });
});

describe("parseStored", () => {
  const stored = serializeStored("user-a", [
    { key: "/api/me/tenants", data: tenants, updatedAt: now - 1000 },
    { key: "/api/t/demo/play/categories", data: categories, updatedAt: now - 1000 },
  ]);

  it("置いた利用者には、置いた一覧を返す", () => {
    expect(parseStored(stored, "user-a", now)).toEqual([
      { key: "/api/me/tenants", data: tenants, updatedAt: now - 1000 },
      { key: "/api/t/demo/play/categories", data: categories, updatedAt: now - 1000 },
    ]);
  });

  it("別の利用者には返さない", () => {
    expect(parseStored(stored, "user-b", now)).toEqual([]);
  });

  it("読んでから日が経った分は捨てる", () => {
    const raw = serializeStored("user-a", [
      { key: "/api/me/tenants", data: tenants, updatedAt: now - STORED_MAX_AGE_MS - 1 },
      { key: "/api/t/demo/play/categories", data: categories, updatedAt: now - STORED_MAX_AGE_MS },
    ]);
    expect(parseStored(raw, "user-a", now).map((query) => query.key)).toEqual(["/api/t/demo/play/categories"]);
  });

  it("形の合わない分と、置かない一覧は捨てる", () => {
    const raw = serializeStored("user-a", [
      { key: "/api/me/tenants", data: [{ slug: "demo" }], updatedAt: now },
      { key: "/api/t/demo/play/attempts/current", data: {}, updatedAt: now },
      { key: "/api/t/demo/play/categories", data: categories, updatedAt: now },
    ]);
    expect(parseStored(raw, "user-a", now).map((query) => query.key)).toEqual(["/api/t/demo/play/categories"]);
  });

  it("違う版で置いた分と、壊れた値は読まない", () => {
    expect(parseStored(stored.replace(`"version":${STORED_VERSION}`, '"version":0'), "user-a", now)).toEqual([]);
    expect(parseStored("{", "user-a", now)).toEqual([]);
    expect(parseStored("null", "user-a", now)).toEqual([]);
    expect(parseStored(null, "user-a", now)).toEqual([]);
  });
});

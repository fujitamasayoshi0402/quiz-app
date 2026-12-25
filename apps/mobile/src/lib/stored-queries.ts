import type { QueryKey } from "@tanstack/react-query";
import * as zod from "zod";
import { MyTenantResponse } from "@/lib/api/generated/model/myTenantResponse.zod";
import { PlayableCategoryResponse } from "@/lib/api/generated/model/playableCategoryResponse.zod";

/**
 * 端末に置く一覧（DEV-234）。アプリを開いたら先に置いた分を出し、裏で読み直す。
 *
 * デプロイの直後や dev が止まっているときは、最初の一覧が出るまで待つ（ADR-0038 の「引き受けること」）。
 * 2 回目からは、前に読んだテナントとカテゴリの一覧ですぐ選べるようにする。
 *
 * - **置くのは、所属するテナントと出題できるカテゴリの一覧だけ。** 挑戦・履歴・復習のように、操作で変わるものは置かない。
 *   古いまま出すと、終わった挑戦を再開させるなど、操作を誤らせる
 * - **利用者ごとに分ける。** 別の利用者が置いた分は読まない（ログアウトのときにも消す）
 * - 読んでから日が経った分と、形が合わない分（前の版のアプリが置いたなど）は捨てる
 *
 * React と端末には触れない。端末への読み書きは `query-store.ts`
 */

/** 置き方を変えたら上げる。違う版で置いた分は読まない */
export const STORED_VERSION = 1;

/** これより前に読んだ分は出さない。所属やカテゴリは変わりうる */
export const STORED_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** 置く一覧と、その形。API の応答と同じスキーマで確かめる */
const STORED: { pattern: RegExp; schema: zod.ZodType }[] = [
  { pattern: /^\/api\/me\/tenants$/, schema: zod.array(MyTenantResponse) },
  { pattern: /^\/api\/t\/[^/]+\/play\/categories$/, schema: zod.array(PlayableCategoryResponse) },
];

export type StoredQuery = { key: string; data: unknown; updatedAt: number };

type Stored = { version: number; user: string; queries: StoredQuery[] };

function schemaOf(key: string): zod.ZodType | undefined {
  return STORED.find(({ pattern }) => pattern.test(key))?.schema;
}

/** 生成されたフックのクエリの鍵は、URL 1 つだけの配列（`getListMyTenantsQueryKey` など） */
export function storedKeyOf(queryKey: QueryKey): string | null {
  const [key] = queryKey;
  return queryKey.length === 1 && typeof key === "string" && schemaOf(key) ? key : null;
}

export function serializeStored(user: string, queries: StoredQuery[]): string {
  return JSON.stringify({ version: STORED_VERSION, user, queries } satisfies Stored);
}

/** 端末から読んだ値のうち、[user] が置いた、新しく、形の合う分だけを返す。壊れていれば空 */
export function parseStored(raw: string | null, user: string, now: number): StoredQuery[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw) as Partial<Stored> | null;
    if (value?.version !== STORED_VERSION || value.user !== user || !Array.isArray(value.queries)) return [];
    return value.queries.flatMap((query: Partial<StoredQuery>) => {
      if (typeof query.key !== "string" || typeof query.updatedAt !== "number") return [];
      if (query.updatedAt > now || now - query.updatedAt > STORED_MAX_AGE_MS) return [];
      const parsed = schemaOf(query.key)?.safeParse(query.data);
      return parsed?.success ? [{ key: query.key, data: parsed.data, updatedAt: query.updatedAt }] : [];
    });
  } catch {
    return [];
  }
}

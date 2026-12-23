/**
 * 見た人どうしで共有するアカウント（デモ。ADR-0029）で入るテナントか。
 *
 * 共有のアカウントが所属するのは、このテナントだけ。回答の履歴や今日の復習に、
 * ほかの人の回答も入ることを添えるのに使う（DEV-236、DEV-254）
 */
export function isSharedDemo(slug: string): boolean {
  return slug === "demo";
}

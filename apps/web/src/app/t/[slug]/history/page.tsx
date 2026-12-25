import { AttemptHistory } from "@/components/history/attempt-history";
import { CategoryScores } from "@/components/history/category-scores";
import { StudyCalendar } from "@/components/history/study-calendar";
import { isSharedDemo } from "@/lib/tenant/shared-demo";

export default async function HistoryPage({ params }: PageProps<"/t/[slug]/history">) {
  const { slug } = await params;
  return (
    <div className="space-y-8">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">履歴</h1>
        {/* 共有のアカウントでは、前に来た人の記録も並ぶ。自分の成績と取り違えないよう添える（DEV-254） */}
        {isSharedDemo(slug) && (
          <p className="text-sm text-muted-foreground">デモは共有のアカウントのため、ほかの人の記録も入ります。</p>
        )}
      </div>
      <section className="space-y-3">
        <h2 className="font-semibold">学習の記録</h2>
        <StudyCalendar slug={slug} />
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold">カテゴリ別の正答率</h2>
        <CategoryScores slug={slug} />
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold">解いたクイズ</h2>
        <AttemptHistory slug={slug} />
      </section>
    </div>
  );
}

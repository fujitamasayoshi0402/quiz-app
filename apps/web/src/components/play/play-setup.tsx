"use client";

import { startedAttemptKey } from "@/lib/play/started-attempt";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiErrorAlert } from "@/components/api-error-alert";
import { OptionGroup } from "@/components/play/option-group";
import { Panel } from "@/components/play/parts";
import { ResumeCard } from "@/components/play/resume-card";
import { DemoStarterCard, findDemoStarter } from "@/components/play/demo-starter-card";
import { ReviewCard } from "@/components/play/review-card";
import { ApiError } from "@/lib/api/fetcher";
import {
  getGetCurrentAttemptQueryKey,
  useListBookmarks,
  useListPlayableCategories,
  useStartAttempt,
} from "@/lib/api/generated/endpoints";
import { type FeedbackMode, parseMode, rememberMode } from "@/lib/play/mode";
import { countInRange, rangeOptions, toCriteria } from "@/lib/play/range";
import { SCOPES } from "@/lib/play/scope";
import { isSharedDemo } from "@/lib/tenant/shared-demo";

const ORDERS = [
  { value: "random", label: "ランダム" },
  { value: "registered", label: "登録順", hint: "レベルの低い順" },
];

/** 画面の初期値は 10 問（要件定義）。「すべて」はサーバーの上限まで出す */
const LIMITS = [
  { value: "5", label: "5 問" },
  { value: "10", label: "10 問" },
  { value: "20", label: "20 問" },
  { value: "all", label: "すべて" },
];

const MODES = [
  { value: "learn", label: "学習モード", hint: "1 問ごとに正誤と解説を見る" },
  { value: "exam", label: "模試モード", hint: "最後にまとめて答え合わせする" },
  { value: "swipe", label: "テンポモード", hint: "縦にスワイプして次々に解く。スマホ向け" },
];

/** 出題条件の選択。カテゴリ → 範囲 → 出題対象・並び・出題数 → フィードバック方式の順に選ぶ。 */
export function PlaySetup({ slug }: { slug: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const categories = useListPlayableCategories(slug);
  const bookmarks = useListBookmarks(slug);

  const [categoryId, setCategoryId] = useState<string>();
  const [rangeValue, setRangeValue] = useState("all");
  const [scope, setScope] = useState("all");
  const [order, setOrder] = useState("random");
  const [limit, setLimit] = useState("10");
  const [mode, setMode] = useState<FeedbackMode>("swipe");

  // カテゴリを最初に選んだら、その下に出る「範囲」まで送る（DEV-213）。狭い画面では、選んでも何も起きないように見えるため。
  // 選び直したときは動かさない。キーボードの矢印でカテゴリを移るたびに、画面が飛ばないように
  const rangeSection = useRef<HTMLElement>(null);
  const revealRange = useRef(false);
  useEffect(() => {
    if (!revealRange.current || !rangeSection.current) return;
    revealRange.current = false;
    scrollIntoViewIfHidden(rangeSection.current);
  }, [categoryId]);

  const start = useStartAttempt({
    mutation: {
      onSuccess: (attempt) => {
        // 開始応答に問題がそろっているので、遷移先で同じ問題を取り直さない（DEV-239）。
        queryClient.setQueryData(startedAttemptKey(slug, attempt.id), attempt);
        rememberMode(attempt.id, mode);
        queryClient.removeQueries({ queryKey: getGetCurrentAttemptQueryKey(slug) });
        router.push(`/t/${slug}/play/session?attempt=${attempt.id}&mode=${mode}`);
      },
    },
  });

  if (categories.isPending) return <Skeleton className="h-64 w-full rounded-2xl" />;
  if (categories.isError) return <ApiErrorAlert error={categories.error} />;

  if (categories.data.length === 0) {
    return (
      <Panel className="space-y-1">
        <p className="font-semibold">出題できるクイズがありません</p>
        <p className="text-sm text-muted-foreground">管理者がクイズを公開すると、ここから解けるようになります。</p>
      </Panel>
    );
  }

  // 入口のカードに出した「まずは5問」は、一覧には出さない（DEV-237）。カードが出ないときは一覧に残し、選べなくならないようにする
  const starter = findDemoStarter(slug, categories.data);
  const listed = categories.data.filter((c) => c !== starter);
  const category = listed.find((c) => c.id === categoryId);
  const ranges = category ? rangeOptions(category) : [];
  const range = ranges.find((r) => r.value === rangeValue) ?? ranges[0];
  // 「あとで見直す問題」に、選んだ範囲で何問あるかを添える。数えられないうちは添えない
  const bookmarked =
    category && range && bookmarks.data ? countInRange(bookmarks.data.items, category, range.range) : undefined;
  const scopes = SCOPES.map((option) =>
    option.value === "bookmarked" && bookmarked !== undefined
      ? { ...option, hint: `${option.hint}・この範囲に ${bookmarked} 問` }
      : option,
  );

  const submit = (discardInProgress = false) => {
    if (!category || !range) return;
    start.mutate({
      slug,
      data: {
        ...toCriteria(category.id, range.range),
        scope,
        order,
        limit: limit === "all" ? undefined : Number(limit),
        discardInProgress,
      },
    });
  };

  // 中断中の挑戦があると 409 が返る。黙って破棄せず、再開か破棄かを選ばせる
  const conflict = start.error instanceof ApiError && start.error.status === 409;

  // デモは共有のアカウントで、今日の復習はほかの見た人の回答から積まれる。初めて来た人には意味が伝わらないため、
  // 最初の画面は「まずは5問」とカテゴリに譲り、復習はいちばん下に共有だと添えて出す（DEV-236）。
  // 中断中の挑戦は上に残す。勝手に破棄しない（DEV-224）。ただし、前に来た人が解きかけてやめた挑戦は、
  // サーバーが中断中として返さず、次に始めたときに破棄する（DEV-254）
  const sharedAccount = isSharedDemo(slug);

  return (
    <div className="space-y-8">
      <DemoStarterCard slug={slug} categories={categories.data} />
      <ResumeCard slug={slug} />
      {!sharedAccount && <ReviewCard slug={slug} />}

      <Section title="カテゴリ">
        <OptionGroup
          name="category"
          columns={2}
          value={categoryId ?? ""}
          onChange={(value) => {
            if (!categoryId) revealRange.current = true;
            setCategoryId(value);
            setRangeValue("all");
          }}
          options={listed.map((c) => ({
            value: c.id,
            label: c.name,
            // 問題数と所要時間は、説明とは別の行にする。続けて書くと、狭い幅で数の途中から折り返す
            hint: (
              <>
                {c.description && <span className="block">{c.description}</span>}
                <span className="block">
                  {c.quizCount} 問・約 {estimateMinutes(c.quizCount)} 分
                </span>
              </>
            ),
            media: c.coverFigureId ? <CoverFigure slug={slug} figureId={c.coverFigureId} /> : undefined,
          }))}
        />
      </Section>

      {category && (
        <>
          <Section title="範囲" ref={rangeSection}>
            <OptionGroup name="range" value={range?.value ?? "all"} onChange={setRangeValue} options={ranges} />
          </Section>
          <Section title="出題対象">
            <OptionGroup name="scope" value={scope} onChange={setScope} options={scopes} />
          </Section>
          <Section title="並び">
            <OptionGroup name="order" columns={2} value={order} onChange={setOrder} options={ORDERS} />
          </Section>
          <Section title="出題数">
            <OptionGroup name="limit" columns={4} value={limit} onChange={setLimit} options={LIMITS} />
          </Section>
          <Section title="答え合わせ">
            <OptionGroup
              name="mode"
              columns={2}
              value={mode}
              onChange={(value) => setMode(parseMode(value))}
              options={MODES}
            />
          </Section>

          {conflict ? (
            <Panel className="space-y-4 border-amber-500/50 bg-amber-50 dark:bg-amber-950/30">
              <div className="space-y-1">
                <p className="font-semibold">中断中のクイズがあります</p>
                <p className="text-sm text-muted-foreground">新しく始めると、中断中のクイズは破棄されます。</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button className="rounded-full" onClick={() => submit(true)} disabled={start.isPending}>
                  破棄して新しく始める
                </Button>
                <Button variant="outline" className="rounded-full" onClick={() => start.reset()}>
                  やめる
                </Button>
              </div>
            </Panel>
          ) : (
            <>
              {start.isError && <ApiErrorAlert error={start.error} />}
              <Button size="lg" className="w-full rounded-full" onClick={() => submit()} disabled={start.isPending}>
                {start.isPending ? "準備しています…" : "始める"}
              </Button>
            </>
          )}
        </>
      )}

      {sharedAccount && <ReviewCard slug={slug} shared />}
    </div>
  );
}

/** 所要時間の目安に使う、1 問あたりの秒数。読んで選び、解説をざっと見る時間 */
const SECONDS_PER_QUIZ = 30;

/** すべて解いたときの目安（分）。1 分に満たなくても 1 分と出す */
function estimateMinutes(quizCount: number) {
  return Math.max(1, Math.ceil((quizCount * SECONDS_PER_QUIZ) / 60));
}

/**
 * カテゴリの代表の図（DEV-197）。どんなクイズかを、名前と説明より先に伝える。
 * 名前が同じラベルにあるので、読み上げには出さない。取れなければ何も出さない
 */
function CoverFigure({ slug, figureId }: { slug: string; figureId: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <span className="flex h-14 w-20 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-white p-1">
      {/* eslint-disable-next-line @next/next/no-img-element -- 署名付き URL へ送られる。Next.js の画像の最適化は通さない */}
      <img
        src={`/api/t/${slug}/play/figures/${figureId}/preview`}
        alt=""
        loading="lazy"
        onError={() => setFailed(true)}
        className="max-h-full max-w-full object-contain"
      />
    </span>
  );
}

/** 画面の下にはみ出していれば、見出しが上に来るまで送る。すでに見えていれば動かさない */
function scrollIntoViewIfHidden(element: HTMLElement) {
  if (element.getBoundingClientRect().bottom <= window.innerHeight) return;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  element.scrollIntoView({ block: "start", behavior: reduceMotion ? "auto" : "smooth" });
}

function Section({ title, children, ref }: { title: string; children: React.ReactNode; ref?: React.Ref<HTMLElement> }) {
  return (
    <section ref={ref} className="scroll-mt-4 space-y-3">
      <h2 className="text-sm font-semibold tracking-tight">{title}</h2>
      {children}
    </section>
  );
}

# 開発ガイドライン

## 1. プロジェクト概要

カテゴリと難易度を自由に定義できる **クイズアプリ**。
管理者が選択式の問題（2〜6 択。正解は複数でもよい）と図解つきの解説を登録し、一般ユーザーがカテゴリ / 難易度を選んで回答する。

**特定の分野に依存しない汎用的なアプリとして設計する。** 扱う分野はアプリの仕様ではなくデータであり、
カテゴリ・難易度はすべて管理画面から CRUD する。分野を前提にしたロジックやスキーマは持たない。

- 一般ユーザー: カテゴリ / 難易度を選んでクイズに回答する
- 管理者: クイズ・カテゴリ・難易度を CRUD する
- リポジトリ: https://github.com/fujitamasayoshi0402/quiz-app （Public / monorepo）
- タスク管理: Jira（課題キー `DEV-*`）
- インフラ: AWS（Terraform で IaC 管理）
- 重視する観点: 設計判断の記録（ADR）・IaC・CI/CD・認証・運用設計・コスト最適化

## 2. 機能要件

### テナント

管理者ごとに独立したクイズ空間を持つ。これを **テナント** と呼ぶ（[ADR-0006](adr/0006-row-level-multi-tenancy.md)）。

- 管理者は招待制で増える。既存の管理者が招待したメールアドレスのみ管理者になれる
- ログインした人は、自分のテナントを 1 つ作り、その管理者になれる。作ったテナントは非公開に限り、クイズと図の数に上限がある（[ADR-0028](adr/0028-let-signed-in-users-create-their-own-tenant.md)）
- 一般ユーザーはテナントに所属し、そのテナントのクイズに回答する
- テナントは URL のパスで識別する（`/t/{slug}/...`）
- テナントは `private` / `public` の公開設定を持つ。`public` のテナントには、ログインした人が一覧から自分で参加できる（[ADR-0025](adr/0025-let-signed-in-users-join-public-tenants.md)）

ユースケース・画面一覧・URL 構成は [要件定義](requirements.md)、各概念の持ち方は [ドメインモデル](domain-model.md) を参照。

### 一般ユーザー
- パスキー（WebAuthn）でユーザー登録・ログイン
- 所属するテナントのカテゴリ / 難易度を選択してクイズに挑戦
- 選択式の問題に回答、正誤判定と解説（Markdown の文章 + draw.io 図解）の閲覧
- 回答履歴・スコアの確認

### 管理者
- パスキーでの管理者登録・ログイン（一般ユーザーとロール分離）
- 招待による管理者・一般ユーザーの追加
- 自テナントのクイズの CRUD（問題文・2〜6 個の選択肢・正解・解説文・図）
- カテゴリ / 難易度の CRUD と、それに紐づくクイズ作成
- 解説図は draw.io（`.drawio` ファイル）で作成し、SVG に書き出して配信

### 共通 / 運用
- クイズの追加・更新時に、テナントの管理者が設定した Slack へ通知（[ADR-0022](adr/0022-publish-quiz-events-through-outbox-and-notify-slack-per-tenant.md)）
- まずは Web アプリ、将来的にスマホアプリ展開

## 3. 技術スタック

| 領域 | 採用技術 | 備考 |
| --- | --- | --- |
| バックエンド | Kotlin 2.3 + Spring Boot 4.1 (Java 21) | Gradle Kotlin DSL。[ADR-0008](adr/0008-use-spring-boot-4.md) |
| DB | Aurora PostgreSQL Serverless v2（min 0 ACU / 自動一時停止） | サービスごとにスキーマ分離。コスト最優先 |
| マイグレーション | Flyway | |
| フロントエンド | Next.js (App Router) + TypeScript + Tailwind CSS + shadcn/ui | TanStack Query / Zod。単体テストは Vitest |
| 認証 | Amazon Cognito（Managed Login、パスワード + パスキー） | ロールはアプリのデータで持つ（[ADR-0016](adr/0016-authenticate-with-cognito-managed-login.md)）。自前実装は設計だけ決めて見送り（[ADR-0027](adr/0027-design-self-hosted-passkeys-and-keep-cognito.md)） |
| コンテナ基盤 | ECS Fargate + API Gateway（HTTP API） | Kubernetes は採用しない。ロードバランサーは置かない（[ADR-0019](adr/0019-expose-api-through-api-gateway-http-api.md)） |
| フロントの配信 | Amplify Hosting | [ADR-0012](adr/0012-serve-frontend-on-amplify-hosting.md) |
| 非同期 / 通知 | EventBridge → Lambda → Slack Incoming Webhook（DLQ に SQS） | 常駐リソースを増やさない |
| ファイル | S3 + CloudFront（`.drawio` 原本と SVG） | API が出す署名付き URL で配る（[ADR-0017](adr/0017-deliver-figures-with-cloudfront-signed-urls.md)） |
| IaC | Terraform（tfstate は S3 + ロック） | |
| CI/CD | GitHub Actions（AWS 認証は OIDC、アクセスキー禁止） | |
| 監視 | CloudWatch Logs / Metrics、OpenTelemetry | |
| 将来のモバイル | React Native (Expo) | TypeScript 資産を再利用 |

## 4. アーキテクチャ方針

マイクロサービスで構築するが、**最初から細かく割らない**。サービス境界は DB スキーマ単位で分離する。

- `quiz-service` … クイズ / カテゴリ / 難易度の CRUD、出題
- `answer` … 回答受付、採点、履歴、スコア。quiz-service 内のモジュールのまま、物理的には分けない（[ADR-0023](adr/0023-keep-answer-as-module-in-quiz-service.md)）
- `notification-service` … EventBridge ルールから起動する Lambda。Slack へ通知
- `news-quiz-drafter` … 毎日起動する Lambda。公式の技術ニュースから、Bedrock でクイズの下書きを作り、S3 に置く。quiz-service が使われたときに取り込む（[ADR-0031](adr/0031-draft-quizzes-from-official-tech-news-with-bedrock.md)）
- 認証は Cognito（マネージド）に寄せ、自前の auth-service は作らない
- モジュール間（quiz と answer）は、呼ぶ側が持つインターフェースで同期に呼ぶ。イベントは、サービスの外へ出すもの（通知）に限る（ADR-0023）
  - **相手のスキーマの表に触れない。相手の型は、2 つのインターフェース（`QuizCatalog`、`AnsweredQuizzes`）に出るものだけを使う。**
    崩れると `ModuleBoundaryTest` が落ちる。相手のデータや型が要るときは、インターフェースに足す
- サービス間は同期 REST を最小限にし、状態変化は EventBridge 経由のイベントで伝搬

### テナントの分離

テナントは単一スキーマ内の `tenant_id` 列で分離する（[ADR-0006](adr/0006-row-level-multi-tenancy.md)）。
**テナント境界を越えた参照は機能不全ではなく情報漏洩である**ため、次の多層で防ぐ。

- テナント配下の全テーブルに PostgreSQL の行レベルセキュリティ（RLS）を設定する。
  アプリケーション側で絞り込みを書き漏らしても DB が行を返さない状態にする
- リポジトリ層の共通機構でテナント条件を強制する。個々の実装者の記憶に依存させない
- 認可は「このリソースにアクセスできるか」という単一の判定に集約する
- 「別テナントの ID を指定したアクセスが結果を返さないこと」を、テナント配下の全エンドポイントで検証する。
  `TenantBoundaryApiTest` が全エンドポイントを Spring から列挙し、**検証ケースのないエンドポイントがあると落ちる。**
  エンドポイントを足したら、同じ PR でケースも足す
- `quiz` / `answer` スキーマにテーブルを足したら、`tenant_id` と RLS も付ける。付け忘れると `TenantIsolationTest` が落ちる

## 5. ディレクトリ構成（monorepo）

```
.
├── apps/
│   ├── web/                 # Next.js フロントエンド
│   └── mobile/              # Expo（React Native）の一般ユーザー向けアプリ（ADR-0032）
├── services/
│   ├── quiz-service/        # Kotlin + Spring Boot
│   ├── notification-service/
│   └── news-quiz-drafter/   # 技術ニュースから下書きを作る Lambda（ADR-0031）
├── libs/
│   └── quiz-events/         # サービスの間で共有するイベントの型（ADR-0022）
├── infra/
│   └── terraform/
│       ├── bootstrap/       # tfstate のバケット
│       ├── modules/
│       └── envs/{dev,prod}/
├── tests/
│   └── api/             # API のスモークテスト（Postman / Newman）
├── docs/
│   ├── ROADMAP.md
│   ├── development-guidelines.md
│   ├── adr/                 # ADR（MADR 形式）
│   ├── architecture/        # C4 図・drawio
│   ├── api/                 # OpenAPI
│   ├── events/              # イベントの JSON の見本
│   └── news-quizzes/        # 技術ニュースの下書きの JSON の見本（ADR-0031）
└── .github/workflows/
```

## 6. 開発規約

### Git
- ブランチ: `main`(本番) ← `develop`(統合) ← `feature/*` / `fix/*` / `docs/*` / `chore/*`
- ブランチ名に Jira キーを含める: `feature/DEV-12-add-quiz-crud`
- コミットは Conventional Commits + Jira キー: `feat(quiz): add quiz CRUD API (DEV-12)`
- `main` / `develop` への直 push は Ruleset `protect-main-develop` で禁止。必ず PR 経由でマージする
- force push / ブランチ削除も禁止
- **CI の集約ジョブ `ci` が通らないとマージできない。** 個別ジョブを必須にすると、
  パスの出し分けでスキップされたときに報告されず、PR が永久にマージできなくなる
- 「マージ前にブランチを最新にする」は求めていない。PR を 1 本ずつ進めているため。
  並行して開発するようになったら、これより merge queue のほうが待ち時間の面で適切

### Jira 連携

GitHub for Atlassian により、コミット・ブランチ・PR が Jira 課題の「開発」パネルに自動で紐づく。
紐付けの条件は **ブランチ名・コミットメッセージ・PR タイトルのいずれかに課題キーが含まれていること**であり、
上記のブランチ・コミット規約を守っていれば自動的に満たされる。

Smart Commits（コミットメッセージからの課題操作）は**紐付けのみを使い、ステータス遷移には使わない**。

- **コミットメッセージは後から修正できない。** 誤記でステータスが飛ぶと、履歴に残り続ける
- コミット規約では課題キーが末尾の括弧内にあり（`(DEV-12)`）、`DEV-12 #done` という
  Smart Commit の構文とは並びが異なる。動作が環境に依存する書き方を規約にしない
- ステータスの変更は Jira 上で行う

### API の URL

テナント配下の API は、**触れる人によってパスを分ける。**

| パス | 必要な条件 |
| --- | --- |
| `/api/t/{slug}/admin/...` | 管理者として所属していること。見学者は、印を付けた GET だけ（下を参照） |
| `/api/t/{slug}/play/...` | 所属していること |
| `/api/me/...` | 認証されていること。テナントを選ぶ前（所属の一覧）や、所属する前（招待の受け入れ、公開テナントの一覧と参加、テナントの作成）に使う |

パスで判定するため、**テナント配下にエンドポイントを足したときに書き忘れても公開されない。**
コントローラごとに注釈を付ける方式だと、付け忘れがそのまま穴になる。

`/api` 配下は例外なく認証を要求する。テナントの判定より先に確かめるため、
認証していない相手には、テナントがあってもなくても同じ 401 を返す。

テナントの外に置く API は `/api/me` だけ。`TenantBoundaryApiTest` の許可リストに理由とともに載せてある。
**増やすほど境界の外が広がる**ため、足すときは理由と、境界を検証するテストを書く。

同じクイズでも、管理 API は正解を含み、出題 API は含まない。
1 つの URL に両方の応答を同居させると、権限の掛け違いで正解が漏れる余地が生まれる。

**見学者（`viewer`）は、管理の API を読むだけ使える**（DEV-196。[ADR-0035](adr/0035-let-shared-demo-account-view-admin-screens-read-only.md)）。共有のデモのアカウントが、デモのテナントで持つロール。出題の API は一般ユーザーと同じ。

- 使えるのは、`@VisibleToViewers` を付けた GET だけ。変更と、印のない GET は 403
- **管理の GET を足したら、見学者に見せるかを決める。** 見せるなら印を付ける。見せないなら `ViewerAccessApiTest` の `HIDDEN_FROM_VIEWERS` に理由を書く。どちらもしないと落ちる
- 人のメールアドレスなど、見に来た人に見せない情報を返すものには付けない（招待の一覧）。デモのクイズの正解は見せる

### lint

**バックエンド。** 整形は ktlint、設計の匂いは detekt が見る。役割が違うので両方走らせる。

```bash
./gradlew :services:quiz-service:ktlintFormat :libs:quiz-events:ktlintFormat   # 自動整形
./gradlew :services:quiz-service:ktlintCheck :services:quiz-service:detekt :libs:quiz-events:ktlintCheck :libs:quiz-events:detekt
```

Kotlin・ktlint・detekt のプラグインの版は、ルートの `build.gradle.kts` が持つ。各プロジェクトは版を書かずに適用する。
プロジェクトごとに版を書くと、プラグインが別々のクラスローダーで読み込まれ、プロジェクトをまたぐ依存が壊れることがある。

ktlint の規約は `.editorconfig` が持つ。**`ktlint_code_style` は `intellij_idea` にしている。**
既定の `ktlint_official` は改行の入れ方が強く、IDE の整形結果と食い違うため。
エディタと lint が別々の形を要求する状態にしない。

detekt で既定から変えたルールは `config/detekt.yml` にあり、それぞれ理由を書いてある。
detekt 1.23.8 は Kotlin 2.0 でコンパイルされているため、**detekt のクラスパスだけ 2.0 系に固定**している。

**web。** 整形は Prettier、書き方の誤りは ESLint が見る（DEV-78）。

```bash
pnpm --filter web format         # 自動整形
pnpm --filter web format:check   # CI と同じ確認
pnpm --filter web lint
```

- 1 行の長さ（120）とインデントは `.editorconfig` から取る。Kotlin と同じ値で、Prettier の設定（`apps/web/prettier.config.mjs`）には書かない
- Tailwind のクラスは、公式の順に並べ替える（`prettier-plugin-tailwindcss`）。`cn` と `cva` の引数も並べ替える
- ESLint からは、見た目に関わるルールを外している（`eslint-config-prettier`）。両方が別々の形を求めないようにする
- **生成物（`src/lib/api/generated/`）は整形しない**（`.prettierignore`）。書き換えると、CI の「作り直して差が出ないか」の検査とぶつかる
- 整形漏れは、commit の前のフック（`lefthook.yml`）と、CI の `frontend` ジョブで止まる。**フックは直さずに知らせるだけ。**
  直したファイルを stage し直すと、一部だけ stage していたときに、stage していない変更まで commit に入る
- 導入のときに全体を整形したコミットは、`.git-blame-ignore-revs` に載せている。GitHub の blame は自動で飛ばす。手元では 1 回だけ設定する（[初回セットアップ](#初回セットアップ)）

### CI

`.github/workflows/ci.yml` が PR と `develop` / `main` への push で動く。

| ジョブ | 内容 |
| --- | --- |
| `changes` | 変更パスを見て後続を出し分ける |
| `backend` | quiz-service。ktlint / detekt → test（Testcontainers）→ カバレッジの集計 → bootJar → イメージのビルド → 脆弱性の検査（Trivy） |
| `notification` | notification-service（Lambda）。ktlint / detekt → test（Testcontainers の LocalStack）→ zip のビルド → 脆弱性の検査（Trivy） |
| `news-quiz-drafter` | 技術ニュースから下書きを作る Lambda。ktlint / detekt → test（Bedrock と RSS と S3 は差し替える）→ zip のビルド → 脆弱性の検査（Trivy） |
| `frontend` | API クライアントの作り直しに差が出ないか → 整形 → 型チェック → lint → 単体テスト → build → イメージのビルド → 脆弱性の検査（Trivy） |
| `mobile` | モバイルアプリ。API クライアントの作り直しに差が出ないか → 整形 → 型チェック → lint → 単体テスト → iOS のバンドルを作る。どこにも載せない |
| `terraform` | `terraform fmt -check` → 各ルートモジュールの `validate`。AWS には触れない |
| `e2e` | docker compose の定義からイメージを作ってアプリ一式を起動し、Playwright で権限まわりと出題・管理の流れを画面から確かめる（[E2E テスト](#e2e-テスト)） |
| `secrets` | gitleaks で履歴から secret を探す。パスで出し分けず、常に走る |
| `ci` | 先行ジョブの結果を集約する |
| `dependency-graph` | develop への push で、Gradle と pnpm の依存の一覧を GitHub に送る。Dependabot alerts が読む（[脆弱性の検出](#脆弱性の検出)） |
| `deploy-dev` | develop への push で、`ci` が通ったあとに dev へ載せる。何を載せるかは、dev で動いているものと比べて決める（`deploy.yml`。[デプロイ](#デプロイ)） |
| `deploy-prod` | main への push で、`ci` が通ったあとに prod へ載せる。**Environment `prod` の承認を待つ**。載せたらリリース（タグとリリースノート）を作る（`deploy.yml`。[リリース](#リリース)） |

**Ruleset の必須チェックには `ci` だけを指定する。** ジョブを足すたびに設定を触らずに済み、
パスの出し分けでスキップされたジョブが「報告されないまま待ち続ける」状態にもならない。

ツールのバージョンは CI でも `.mise.toml` から取る。CI 側で別に指定すると二重管理になる。

**アクションは、タグではなくコミットの SHA で固定する**（`uses: actions/checkout@<SHA> # v7.0.1`）。
タグは付け替えられるため、アクションのリポジトリが乗っ取られると、書き換えられたコードがそのまま動く。
デプロイのジョブは AWS のロールを引き受けるので、dev にまで届く。

- 上げるのは Dependabot（`.github/dependabot.yml`）。週に 1 回、すべてのアクションをまとめて 1 本の PR にする。行末のコメントの版も一緒に書き換わる
- 公開から 7 日たっていない版は入れない。乗っ取りで出された版は、公開から数日のうちに見つかることが多い
- 手で足すときも SHA で書く。SHA はリリースのタグから引く（`gh api repos/<所有者>/<名前>/commits/<タグ> -q .sha`）
- `gradle/actions` は v6 から、キャッシュの部分が MIT ではなく Gradle の利用規約で配られる。公開リポジトリは無料のため、同意して使っている

**ランナーの OS も版を固定する**（CI は `ubuntu-26.04`、デプロイは `ubuntu-24.04-arm`）。`ubuntu-latest` は GitHub の予定で切り替わり、その日から CI が落ちうる。
上げるときは、新しい版で全ジョブを流してから替える。古い版がなくなる前には、実行の注意（annotation）で予告が出る。

PR に新しく push すると、動いている古い実行は止まる。develop / main への push では止めない。
develop では最後にデプロイが走り、マイグレーションの途中で止めると、どこまで流れたかが分からなくなる。

ただし、**待っている実行は取り消される。** GitHub は、同じ concurrency のグループで待てる実行を 1 つに限る。
develop に続けてマージすると、間の実行は流れないまま取り消される。デプロイはこれを前提に、直前の push ではなく、
dev で動いているものとの差で載せるものを決めている（[デプロイ](#デプロイ)）。

**コンテナイメージのビルドは、レイヤーを GitHub Actions のキャッシュに持ち越す**（DEV-87。buildx の `type=gha`）。
依存の層を作り直さない。

- **キャッシュに書くのは develop / main への push だけ。** PR は読むだけにする（`ci.yml` の `IMAGE_CACHE_TO`）。
  PR で書いたキャッシュはその PR からしか読めず、マージしたあとは使われないまま上限（リポジトリで 10 GB）を埋める
- 置き場所は `quiz-service` と `web`（CI。amd64）、`quiz-service-arm64`（デプロイ）に分ける。CPU が違えば中身も違う
- デプロイは、buildx で作ったイメージを docker に読み込み、`docker push` で ECR に上げる。
  buildx の push は ECR のマニフェストを読む権限（`ecr:BatchGetImage`）を要し、デプロイのロールには与えていない
- `e2e` は docker compose の定義から `docker buildx bake` でビルドし、`backend` と `frontend` が書いたキャッシュを読む。
  できたイメージを docker に読み込み、`docker compose up --no-build` で起動する
- quiz-service の Dockerfile は、Gradle の本体と依存を、キャッシュのマウントではなくレイヤーに置く（`downloadDependencies` タスク）。
  マウントの中身はキャッシュに残らず、ソースを変えるたびに Gradle の本体から取り直すことになる
- ECR をキャッシュの置き場所にする方法は採らなかった。PR のジョブは AWS のロールを引き受けられない（Environment `dev` は develop からだけ使える）

**効くのは、イメージの中身が変わらないときと、e2e。** ソースを変えたときは、依存の層（約 340 MB）をキャッシュから取り出すのに 24〜35 秒かかり、
依存を取り直す時間とあまり変わらない。導入の前後で測った、イメージを作る段の時間（CI、amd64）。

| イメージ | 以前 | 中身が変わらない | ソースを変えた |
| --- | --- | --- | --- |
| quiz-service（`backend`） | 約 90 秒 | 5 秒未満 | 約 80 秒 |
| web（`frontend`） | 約 40 秒 | 約 5 秒 | 約 40 秒 |
| 両方を作って読み込む（`e2e`） | 130〜145 秒 | 約 50 秒 | 約 93 秒 |

- develop / main への push では、キャッシュを書く分、10〜20 秒延びる
- さらに縮めるなら、`backend` が Docker の外で作った jar をイメージに入れる（setup-gradle のキャッシュは数秒で戻る）。
  ローカルと CI でイメージの作り方が分かれるため、いまは採らない

**使われなくなったキャッシュは、毎日片付ける**（DEV-101。`cache-cleanup.yml`）。
キャッシュには上限（リポジトリで 10 GB）があり、超えると GitHub が最後に使われたのが古いものから消す。
使われないものが上限を埋めると、たまにしか使わないが効いているもの（デプロイの arm64 のレイヤーなど）が先に消されうる。

- 閉じた PR のキャッシュを消す。その PR からしか読めない
- develop / main のキャッシュは、3 日を超えて使われていないものを消す。中身が変わると新しいキーで書き直され、古いものが残る（Gradle の依存は push のたびに約 240 MB）。
  キーの形からは古いかどうかを決められない。mise は、同じ形のキーでジョブごとに別のツールの組を持つ
- イメージのレイヤー（キーが `buildkit-` / `index-` で始まる）は消さない。どのレイヤーをまだ索引が指しているかは、キーから分からない
- PR を閉じたときには消さない。フォークからの PR では、トークンにキャッシュを消す権限がない
- 手で流すときは、`gh workflow run cache-cleanup.yml -f dry-run=true` で消すものだけを確かめられる

変更のパスの一覧（`.github/path-filters.yml`）は、CI の出し分けとデプロイで共有している。

### secret の検出

リポジトリは Public のため、**一度 push した secret は、履歴から消しても漏れたものとして扱う。**
[gitleaks](https://github.com/gitleaks/gitleaks) で 2 段に止める。

| いつ | どこで | 見る範囲 |
| --- | --- | --- |
| commit の前 | pre-commit のフック（[lefthook](https://lefthook.dev/)、`lefthook.yml`） | ステージした差分 |
| PR と push | CI の `secrets` ジョブ | HEAD から辿れる履歴すべて |

フックは入れ忘れや `--no-verify` ですり抜けるため、CI でも見る。
どちらも見つけた値はログに出さない（`--redact`）。CI のログは誰でも読める。

フックは clone ごとに 1 回入れる（[初回セットアップ](#初回セットアップ)）。

見つかったとき。

- **commit の前に止まった**: その値をファイルから外し、環境変数や Secrets Manager から読むようにする
- **CI で止まった**: すでに push されている。**まず値を無効にする**（キーの削除、パスワードの変更）。
  force push を禁止しているため、履歴は書き換えない。無効にしたうえで `.gitleaksignore` にフィンガープリントを足す
- **誤検知**: 行末に `gitleaks:allow` を書くか、`.gitleaksignore` にフィンガープリントを足す。どちらも理由を残す

いまは許可リストを持っていない。ローカル専用の認証情報（`docker-compose.yml` の `quiz` など）は、既定のルールに当たらない。

### 脆弱性の検出

依存とコンテナイメージの脆弱性を、2 つの道具で見る（DEV-113）。

| 道具 | いつ | 見る範囲 |
| --- | --- | --- |
| [Trivy](https://trivy.dev/)（CI） | PR と push。`backend` / `notification` / `frontend` のジョブ | 作ったイメージ（quiz-service、web）と、Lambda の zip（notification-service）。jar、Node.js の依存、ベースイメージの OS のパッケージ |
| Dependabot（GitHub） | 新しい脆弱性が公表されたとき | develop の依存（Gradle、pnpm）。見つけたら Security タブに知らせ（alerts）、修正版に上げる PR を作る（security updates） |

**CI が止めるのは、修正版が出ている HIGH 以上だけ**（`trivy.yaml`）。修正版のないものは、止めても待つことしかできない。
Dependabot は、CI を通ったあとに公表された脆弱性を拾う。CI は、PR が足した依存と、作り直したイメージを見る。

- **見るのは、動くときに載るものだけ。** イメージと zip を調べるので、テストやビルドの道具は入らない。
  Gradle の依存の一覧を GitHub に送るときも、実行時の依存（`runtimeClasspath` / `productionRuntimeClasspath`）に絞る（`dependency-graph` ジョブ）
- GitHub は、どちらの依存もファイルからは読み切れない。そのため、Dependabot alerts は `dependency-graph` ジョブが送った一覧を見る
  - Gradle: 版を Spring Boot の BOM が決めるので、`build.gradle.kts` に版がない。依存の一覧を Gradle に解かせて送る
  - pnpm: `pnpm-lock.yaml` を読まず、`package.json` に直接書いた依存（30 件ほど）しか見ない。Trivy で lockfile から一覧を作って送る（間接的な依存を含めて 870 件ほど）。
    ビルドの道具も Amplify のビルドで動くため、開発用の依存も含める
- Dependabot は、Gradle と pnpm について版を上げるだけの PR は作らない（`open-pull-requests-limit: 0`）。脆弱性の修正だけが PR になる
- web のイメージから npm を外している。実行には node だけを使い、npm が抱える依存は検査に掛かるだけ
- **npm の依存は、公開から 7 日たっていない版を入れない**（DEV-126。`pnpm-workspace.yaml` の `minimumReleaseAge`）。アクションと同じ日数。
  依存を足すときと上げるときは、7 日より新しい版を選ばない。lockfile からのインストール（CI、Docker、Amplify）でも lockfile の版を確かめ、新しすぎる版があれば止まる
- Trivy のアクションは使わず、mise で版を固定して入れる（`.mise.toml`）。Trivy のアクションは、タグを乗っ取られて書き換えられたことがある
- 手元でも同じ基準で流せる

```bash
docker build -f services/quiz-service/Dockerfile -t quiz-service:local .
trivy image quiz-service:local                 # trivy.yaml を読む。止まる基準も CI と同じ
```

**見つかったとき。**

1. **直せるなら直す。** 依存は修正版に上げる。Spring Boot が版を決める依存（Tomcat、Jackson など）は、`services/quiz-service/build.gradle.kts` の
   `extra["<名前>.version"]` で上書きする。プロパティの名前は Spring Boot の `spring-boot-dependencies` の pom にある。
   Spring Boot を上げて、同じか新しい版になったら上書きを消す
2. ベースイメージの OS のパッケージは、ベースイメージの更新を待つ。CI は毎回、タグの最新を取り直す。
   web と quiz-service のイメージは、ビルドのときに OS のセキュリティの更新を入れる（`apt-get upgrade`、DEV-132、DEV-228）。公式イメージは修正が出てから作り直されるまでに間があり、Node の版を固定したタグは、次の版が出ると作り直されないため
   修正版が公開から 7 日たっていなければ、pnpm が入れない。急ぐなら、`pnpm-workspace.yaml` の `minimumReleaseAgeExclude` に版まで書いて足し（`<名前>@<版>`）、7 日たったら外す。
   Dependabot の PR も同じ理由で作れないか、CI で止まる
3. **直せないものは `.trivyignore.yaml` に足す。** 影響がない理由（`statement`）と、見直す期限（`expired_at`）を必ず書く。
   期限を過ぎると CI がまた止まり、見直すきっかけになる
4. 公表されたばかりの脆弱性で、関係のない PR まで止まることがある。別の PR で直してから、元の PR を流し直す

### テスト

```bash
./gradlew :services:quiz-service:test   # レポート: services/quiz-service/build/reports/jacoco/test/html/index.html
pnpm --filter web test                  # web の単体テスト（Vitest）
```

| 種類 | 対象 | 置き場所の例 |
| --- | --- | --- |
| 単体テスト | ドメインの不変条件、ユースケースの分岐。DB を使わない | `quiz/domain/QuizTest.kt`、`answer/usecase/AttemptUseCaseTest.kt` |
| API テスト | コントローラから DB まで。Testcontainers の PostgreSQL を使う | `quiz/controller/QuizApiTest.kt` |
| 構造のテスト | 規約が守られているか。守られていなければ落ちる | `TenantBoundaryApiTest`、`TenantIsolationTest`、`OpenApiSnapshotTest`、`ModuleBoundaryTest`、`QueryCountApiTest`（件数によって SQL が増えないか） |
| スモークテスト | デプロイした環境で、主要な導線が通るか。Newman で流す | `tests/api/` |
| web の単体テスト | 画面の部品が守る性質。DOM を使わず、HTML の文字列にして確かめる | `apps/web/src/components/markdown.test.tsx` |
| E2E テスト | 画面をまたいだ流れ（ログイン、招待、ロールによる出し分け、作ったクイズを解く、中断と再開）。Playwright で流す | `tests/e2e/` |
| 負荷試験 | どれだけの利用に耐えるか、どこが先に詰まるか。dev に向けて手で流す。k6 を使う | `tests/load/` |

**単体テストにするのは、分岐や不変条件を持つものだけ。** リポジトリへ素通しするだけのユースケースには書かない。
SQL が担うこと（絞り込み・並び順・行レベルセキュリティ・連鎖削除）は、フェイクでは確かめられないので API テストで見る。
web も同じで、崩れると困る性質（解説で HTML を通さないなど）を持つ部品にだけ書く。画面をまたぐ流れは E2E テストが見る。

#### テストデータ

**テストごとに新しいテナントを作り（`TestTenant.create()`）、片付けない。**
テナントの分離がそのままテスト同士の分離になり、別のテストが残した行は見えない。

- 片付けを書かないので、テーブルを足しても各テストの後始末を直さずに済む
- 後始末の書き忘れで次のテストだけが壊れる、という事故も起きない
- テナントの ID と slug は毎回作る。固定すると、テスト同士でぶつかる
- 利用者を区別したいテストは `TestAuth.createUser()` で作る
- テナントをまたいで数える検証（シードの検証など）は、対象のテナントに絞る

#### 単体テストの差し替え

依存は**手書きのフェイク**（`support/fake/`）で差し替える。モックライブラリは使わない。
「どう呼ばれたか」ではなく「結果どうなったか」を確かめるためで、内部の書き換えでテストが壊れにくい。

`TenantTransaction` は本物を使い、内側のトランザクションと DB の設定だけを外す（`fakeTenantTransaction()`）。
**テナントが決まっていなければ失敗する点は本物のまま**にしている。

#### カバレッジ

JaCoCo で計測し、CI のジョブサマリーに出す。**閾値でビルドは落とさない。**
数値を目標にすると、意味の薄いテストが増える。守りたい性質（テナント境界の網羅など）は、構造のテストが担保している。

#### スモークテスト

Postman のコレクション（`tests/api/`）を Newman で流し、**デプロイした環境で主要な導線が通るか**を確かめる。
管理（カテゴリ・難易度・クイズを作る）→ 出題 → 回答 → 結果 → 解説図（draw.io、画像、PDF）→ 招待 → テナントの境界 → 起こす口（dev だけ）→ 片付け、の順に 44 本を呼ぶ。
画像と PDF は、ブラウザと同じく S3 へ直接上げる（`tests/api/fixtures/`）。

スモークテストの利用者（`smoke@example.com`、Terraform の `modules/auth` が作る）でアクセストークンを取り、`Authorization` に付けて呼ぶ。
web の proxy は、ログインのセッションが無い要求の `Authorization` をそのまま渡す。ローカルも dev の Cognito の利用者を使う。

```bash
cd infra/terraform/envs/dev
TOKEN=$(AUTH_CLIENT_SECRET="$(terraform output -raw auth_client_secret)" \
  SMOKE_USER_PASSWORD="$(terraform output -raw smoke_user_password)" \
  ../../../../.github/scripts/smoke-token.sh "$(terraform output -raw auth_client_id)" smoke@example.com)
cd -

docker compose up -d
pnpm test:api --env-var accessToken=$TOKEN                                               # web の proxy を通して呼ぶ
pnpm test:api --env-var accessToken=$TOKEN --env-var baseUrl=http://localhost:8080        # API を直接呼ぶ
pnpm test:api --env-var accessToken=$TOKEN --env-var baseUrl=https://develop.<Amplify のアプリの ID>.amplifyapp.com   # dev
```

dev では、デプロイの最後に自動で流れる（[デプロイ](#デプロイ)）。トークンの期限は 1 時間。

**JUnit の API テストと守備範囲を重ねない。** 細かい仕様や境界値は JUnit が見る。
こちらは「つながっているか」（web → API → DB、利用者の識別、マイグレーション）だけを見る。
同じことを両方で検証すると、仕様を変えるたびに 2 か所を直すことになる。

- **専用のテナント `smoke` で動く**（シード `db/smoke/R__smoke_data.sql`。prod にも入る）。デプロイのたびに作っては消すので、
  デモのテナントでやるとゴミ箱にたまる。作ったものは最後に消し、途中で失敗しても片付けの段は実行される
- スモークテストの利用者は、シードでメールアドレスだけを登録してある。最初のトークンが届いたときに結び付き、`smoke` テナントの管理者になる（[最初の管理者](#最初の管理者)と同じ仕組み）
- **コレクションは手で書く。** OpenAPI から生成すると、呼ぶ順番と、作った ID を次の要求で使う流れを表せない。
  生成したものに検証を書き足しても、生成し直すと消える
- Postman のアプリでそのまま開ける。書き換えたら、ローカルで流してから commit する
- Newman は `.mise.toml` で固定している（`mise install` で入る）

#### E2E テスト

[Playwright](https://playwright.dev/) で、**権限まわりと、出題・管理の主な流れを画面から**確かめる（`tests/e2e/`）。
ログインのあとに元の画面へ戻るか、ロールによって管理画面に入れるか、招待のリンクで招待された人だけが参加できるか。
管理者が作って公開したクイズ（解説の画像を含む）を一般ユーザーが解き、結果と履歴で振り返れるか。途中でやめたクイズを続きから解けるか（DEV-111）。
管理者が、影響を確かめてからテナントを公開し、非公開に戻せるか（DEV-129）。公開したテナントに、未所属の人が一覧から参加でき、退会できるか（DEV-130、DEV-157）。管理者が、使っていない解説図を一覧から消せ、使われている図からは使っている問題の編集画面へ移れるか。編集画面で図を外して消せるか（DEV-166〜DEV-168）。未所属の人が自分のテナントを作り、クイズを作って解けるか（DEV-139）。AI が作った下書きを管理者が確かめて公開し、解く人に出典が示されるか（DEV-162）。
見に来た人が「デモとして入る」で、ログインせずにデモのテナントのクイズを解けるか（DEV-151）。管理画面を見学でき、保存しても変わらないか（DEV-196）。
API の細かい仕様は JUnit、デプロイした環境のつながりはスモークテストが見る。ここは画面をまたいだ流れだけを見る。

```bash
cd infra/terraform/envs/dev
export E2E_USER_PASSWORD="$(terraform output -raw e2e_user_password)"
cd -

docker compose up -d                                  # ローカルの一式に向けて流す
pnpm --filter e2e exec playwright install chromium    # 初回だけ
pnpm test:e2e
```

- **ログインは、利用者ごとに 1 回だけ Managed Login の画面で行い、Cookie を保存して使い回す**（`auth.setup.ts`）。
  本物のログインの流れを毎回通しつつ、Cognito の画面に依存するのを `support/sign-in.ts` の 1 か所に閉じ込める。
  認証を自前の実装に替えるなら（[ADR-0027](adr/0027-design-self-hosted-passkeys-and-keep-cognito.md)）、ここを Chrome の仮想の認証器でのログインに書き換える
- API でトークンを取ってセッションの Cookie を作る方法は採らなかった。速いが、ログインの画面とコールバックを通らず、テストが Cookie の暗号鍵を持つことになる
- 利用者は、管理者・一般ユーザー・未所属・招待される人の 4 人。Cognito の利用者は Terraform（`modules/auth` の `e2e_user_emails`）が作り、パスワードは全員で共通
- **所属とロールは、テストの前に DB に作る**（`fixtures.sql` を `global-setup.ts` が docker compose の postgres に流す）。
  そのため、docker compose で起動した一式（ローカルと CI）にだけ向ける。dev の DB には E2E の所属がなく、dev でログインしてもどこにも入れない
- **E2E のテナントのカテゴリ・クイズ・図・回答は、テストの前に行ごと消し、再開のテストが解く 2 問だけを入れ直す**（`fixtures.sql`）。
  管理のテストは決まった名前でカテゴリを作るため、前の実行の残りがあると作れない。論理削除ではゴミ箱にたまる
- 中断と再開は、スマホの幅（360px）で流し、各画面が横にはみ出さないことも見る（[コード](#コード)の「画面の幅」）
- 流していないもの: draw.io で図を描く（`embed.diagrams.net` の画面に依存する）、まとめて取り込む（読み取りの規則は JUnit が見る。画面はファイルを選ぶだけ）
- 招待される人の所属は、テストの前に外す。何度流しても、同じ状態から始まる
- 「デモとして入る」のテストは、共有のデモのアカウント（シードの利用者）で解く。解きかけたクイズは、テストの前に消す（`fixtures.sql`）。ローカルで流すときは、`.env` に `AUTH_DEMO_USER_*` を入れる
- **デモのクイズは、テストの前にデモのパックを流して入れる**（`support/demo-pack.ts`。[ADR-0034](adr/0034-keep-quiz-content-as-packs-and-load-through-api.md)）。シードはデモのクイズを入れない。
  E2E の管理者のトークンを Cognito から取り（`.env` か環境変数の `AUTH_ISSUER`・`AUTH_CLIENT_ID`・`AUTH_CLIENT_SECRET` と `E2E_USER_PASSWORD`）、流す間だけデモのテナントの管理者にする。
  所属を残すと所属が 2 つになり、「所属が 1 つならテナントへ直接移る」のテストが前提を失う。画面の撮影は、撮るときに所属を足す（`capture.sql`）
- 公開テナントに参加するテストは、終わったら未所属の人の所属を外し、テナントを非公開に戻す（`afterAll`）。ほかのテストが、未所属のまま・非公開のままであることを前提にしている
- テナントを作るテストは、終わったら未所属の人が作ったテナントを消す（`afterAll`。論理削除）。途中で止まって残っても、`fixtures.sql` がテストの前に消す
- テスト同士が状態を共有する（招待を受け入れると所属が増える）ため、並列にせず、やり直しもしない
- **ダイアログを閉じたら、`toBeHidden()` で消えきるのを待ってから次を押す**（DEV-143）。閉じる動きの間（約 100ms）はダイアログの外が隠れたままで、同じ名前のボタンを探すと閉じかけのダイアログの中のものを押してしまう
- **パスワードを入力するプロジェクト（setup と login）では、トレースもスクリーンショットも残さない。**
  トレースにも、失敗したときの画面の記録（アクセシビリティのツリー）にも入力した値が残り、CI の成果物は公開リポジトリでは誰でも取り出せる。
  CI が保存するのは、保存した Cookie を使うテスト（e2e のプロジェクト）の結果だけ。ログインの操作が失敗したときは、パスワードの欄を空にしてから失敗させる

CI では `e2e` ジョブが、バックエンドか画面か E2E に関わるものが変わったときに流す。フォークからの PR には secret が渡らないため動かさない。
ローカルと同じく dev の Cognito でログインするため、リポジトリ（Environment ではない）に次を置く。PR のジョブは Environment `dev` を使えない（develop からだけ使える）。

| 名前 | 種類 | 値 |
| --- | --- | --- |
| `AUTH_ISSUER` | variable | `terraform output -raw auth_issuer` |
| `AUTH_CLIENT_ID` | variable | `terraform output -raw auth_client_id` |
| `AUTH_CLIENT_SECRET` | secret | `terraform output -raw auth_client_secret` |
| `E2E_USER_PASSWORD` | secret | `terraform output -raw e2e_user_password` |
| `DEMO_USER_PASSWORD` | secret | `terraform output -raw demo_user_password`。「デモとして入る」（ADR-0029）のため、docker compose の web に渡す |

**Dependabot の PR には、リポジトリの secret が渡らない**（変数は渡る）。上の 3 つの secret は、Dependabot の secret にも同じ値を置く。
無いと、Dependabot の PR で `e2e` が落ち、マージできない。

```bash
cd infra/terraform/envs/dev
terraform output -raw auth_client_secret | gh secret set AUTH_CLIENT_SECRET --app dependabot
terraform output -raw e2e_user_password | gh secret set E2E_USER_PASSWORD --app dependabot
terraform output -raw demo_user_password | gh secret set DEMO_USER_PASSWORD --app dependabot
```

#### README の画面

README の画面（スクリーンショットと GIF）は、Playwright のスクリプトで撮る（DEV-180。`tests/e2e/capture/`）。**画面を変えたら撮り直す。** 手で撮ると、古いまま残る。

```bash
cd infra/terraform/envs/dev
export E2E_USER_PASSWORD="$(terraform output -raw e2e_user_password)"
export AUTH_DEMO_USER_EMAIL=demo@example.com AUTH_DEMO_USER_PASSWORD="$(terraform output -raw demo_user_password)"
cd -

docker compose up -d --build              # 「デモとして入る」を使うため、デモのアカウントを渡して起動する
pnpm --filter e2e capture                 # docs/images/ に PNG を書き（web のトップに出す 3 枚は apps/web/src/assets/screenshots/ にも）、tests/e2e/capture/output/ に動画を残す
tests/e2e/capture/make-gifs.sh            # 動画を GIF にして docs/images/ に置く（ffmpeg が要る）
pnpm --filter e2e web-images              # リンクを共有したときのカード（OGP）と、favicon・Apple のアイコンを作り直す（DEV-194）
```

- E2E と同じく、docker compose で起動した一式に向けて撮る。**E2E の CI では流さない**（設定を `capture.config.ts` に分けている）
- 撮るのはデモのテナント（シード）。見に来た人が見るものと同じ画面にする。AI の下書きと、E2E の管理者をデモのテナントの管理者にする所属は、`capture/capture.sql` が入れる。何度流しても同じ状態に戻る
- 見る人の画面は「デモとして入る」で、管理者の画面は E2E の管理者で撮る。ログインは E2E と同じく setup が画面から 1 回だけ行い、撮る側は保存した Cookie だけを使う。パスワードの欄は映らない
- 動画にはマウスのカーソルが映らないので、押した場所に輪を出す（`capture/support.ts`）
- パソコンの幅の画面は、中身（中央の 640px）のまわりだけを切り出し、縦は 960px までにする。README で文字が小さくならないように
- GIF は 1 本 2 MB ほどに収める（幅、コマ数、色数を絞る。`make-gifs.sh`）
- 撮ったら、映っているものを目で確かめる。メールアドレスは `example.com` のものだけが映る

#### 負荷試験

dev に向けて、[k6](https://k6.io/) で手で流す（DEV-112）。CI では流さない。手順、費用、測った結果は [負荷試験](load-test.md) にある。

- **専用のテナント `load` と、負荷試験の利用者 51 人で流す**（シード `R__load_data.sql`、Terraform の `load_user_emails`）。
  利用者ごとに流量の上限があり、1 人では負荷にならない
- API 全体の流量の上限（20 件/秒）は、試験の間だけ `-var 'api_throttling=...'` で上げ、終わったら戻す
- API Gateway を直接叩く。web の proxy は通さない

### OpenAPI

定義は `docs/api/openapi.yaml` にある。**手で書かない。** コードから生成して固定している。

```bash
# API を変えたら再生成してコミットする
UPDATE_OPENAPI=true ./gradlew :services:quiz-service:test --tests '*OpenApiSnapshotTest'
pnpm --filter web generate:api
```

再生成を忘れると `OpenApiSnapshotTest` が落ちる。**落ちること自体が仕組み**なので、
テストを直すのではなく定義を再生成する。

フロントの API クライアント（`apps/web/src/lib/api/generated/`）も生成物で、リポジトリに持つ。
[orval](https://orval.dev/) が定義から TanStack Query のフックと Zod スキーマを作る。
生成し直さないと差分が残るため、CI で検出できる。

**応答は Zod で検証する。** 定義とずれた応答は、画面の奥で `undefined` として壊れる前に
`apps/web/src/lib/api/fetcher.ts` で落ちる。

定義の `required` は、Kotlin のクラスから書き込んでいる（`KotlinRequiredPropertyConverter`）。
**null を許さず、既定値もない引数が必須になる。** springdoc は null 許容しか読まないため、
これがないと応答のすべての項目が省略可能として生成される。

起動中は Swagger UI から定義を読める。

```
http://localhost:8080/swagger-ui.html
```

**環境で出し分けない。** リポジトリが Public で定義もコミットしてある以上、UI を隠しても何も守れない。
「試す」操作も認証を通るため、公開される範囲は API そのものと変わらない。

### イベント

quiz-service は、クイズの変更をイベントとして送る（[ADR-0022](adr/0022-publish-quiz-events-through-outbox-and-notify-slack-per-tenant.md)）。
型は `libs/quiz-events` にあり、受け手（notification-service）と共有する。**共有するのは型だけ**で、JSON の読み書きはそれぞれのサービスが持つ。

- **クイズの変更と同じトランザクションで、`quiz.outbox` に書く。** 変更が失敗すれば、イベントも残らない
- 1 回の操作で 1 つ。何も変えずに保存したときは書かない。削除と復活は書かない
- 正解、選択肢、解説は載せない。バスとアーカイブとログは quiz-service の外にある
- quiz-service は、HTTP の応答とは別の JsonMapper でイベントを書く（`QuizEventJson`）。API のための設定の変更が、イベントの形に及ばないようにする

**形は `docs/events/` の見本に固定する。** 2 つのサービスは別々にデプロイされ、送る側と受ける側の版は一時的にずれる。
送る側は書き出したものが見本と同じであることを（`QuizEventSamplesTest`）、受ける側は見本を読めることを確かめる。

```bash
# イベントの形を変えたら、見本を作り直してコミットする
UPDATE_EVENT_SAMPLES=true ./gradlew :services:quiz-service:test --tests '*QuizEventSamplesTest'
```

作り直す前に、受け手が新しい形を読めるかを考える。**項目を足すだけなら版（`version`）を上げない。**
消す・意味を変えるときは版を上げ、受け手が新旧どちらも読めるようにしてから、送る側を替える。

**送るのは 2 か所**（DEV-97。`quiz/infrastructure/outbox/`）。

| いつ | 何が | 送れなかったら |
| --- | --- | --- |
| コミットの直後 | `OutboxPublisher`。別のスレッドで送り、送れたら `published_at` を付ける。**操作の応答は、送れたかどうかを待たない** | 行が残る |
| 利用者の要求で DB を使ってから 5 分の間、1 分ごと | `OutboxRelay`。1 分より古い送れていない行を、テナントをまたいで古い順に送る | 次の回、または次に誰かが使ったとき |

- **拾い直しは、いつも動かさない。** 定期的に DB へ接続すると、Aurora が一時停止しなくなる（min 0 ACU）。
  利用者を特定できた要求（毎回 DB から利用者を引く）があってから、5 分だけ動く。拾い直し自身が DB を使っても数えない
- **起動したときには拾わない。** 止まっていたタスクを起こすたびに、Aurora まで起こさない
- そのため、送れなかったものは**次に誰かが使うまで遅れる。** 通知は急がないため、受け入れている（ADR-0022）
- 拾い直しは `app.outbox_relay` を立て、`FOR UPDATE SKIP LOCKED` で読む。デプロイの入れ替え中にタスクが 2 つあっても、同じ行を送らない。それでも重なったものは、受け手がイベントの ID で捨てる
- 拾い直しは、送ってから 7 日たった行を消す。送れていない最も古い行の経過時間をログに出し、3 分を超えるとアラームが鳴る（[アラーム](#アラーム)）
- `PutEvents` は 1 回 10 件まで。一部だけ失敗した応答も扱い、失敗したものは行を残す
- 間隔と時間は `app.events.relay.*`（`EventsProperties`）で変えられる。テストでは止め、手で呼ぶ
- ローカルは LocalStack の EventBridge のバス（`quiz-app-local`）へ送る。起動のたびに作る。テストはメモリのバスに送り、EventBridge へ届くことは LocalStack を使うテスト（`EventBridgeEventBusLocalStackTest`）が見る

### コード
- バックエンド: レイヤード（controller / usecase / domain / infrastructure）、テストは JUnit5 + Testcontainers
- フロント: Server Components 優先、API 呼び出しは生成した TanStack Query のフック、応答は Zod で検証
- 管理者が書いた文章（解説）は `components/markdown.tsx` で表示する。**`dangerouslySetInnerHTML` は使わない。**
  生の HTML を通さず、画像は解説図を指したもの（`figure:<図の ID>`）だけを出す
  （[ADR-0018](adr/0018-write-explanations-in-markdown-and-render-on-screen.md)、[ADR-0020](adr/0020-reference-figures-from-explanations-and-add-images-and-pdfs.md)）
- フォーム: react-hook-form + 生成した Zod スキーマ。**定義に表れない規則だけを足す**（空白だけの入力、公開の条件など）。最終的な判定はバックエンド
- 画面の幅: **360px まで崩さない**（一般的なスマホの下限）。320px でも横スクロールを出さない。
  テーブルは狭い幅で列を減らし、畳んだ列は主となる列の下に小さく出す（`hidden sm:table-cell` と `sm:hidden`）
- API 定義はコードから生成し、`docs/api/openapi.yaml` に固定する（[ADR-0010](adr/0010-generate-openapi-from-code.md)）。
  **真実はコードであり、定義はその写像。** フロントの型は固定した定義から生成する

### ドキュメント
- 技術選定・設計判断は必ず [ADR](adr/) に残す。運用ルールは [docs/adr/README.md](adr/README.md) を参照
- 記録対象は「後から変更するのが高くつく決定」に限定する。ライブラリの細かな選択は対象外
- セキュリティの対策と残るリスクは、[セキュリティレビュー](security-review.md)に OWASP Top 10 の観点ごとにまとめている。認証や公開の範囲を変えたら、該当する観点を見直す
- クイズの中身（デモのテナントと、自分で作ったテナント）は、[クイズの書き方](content-guide.md)に従って書く。置き場所と流し込み方は [ADR-0034](adr/0034-keep-quiz-content-as-packs-and-load-through-api.md)

## 7. ローカル開発

### 初回セットアップ

開発ツールのバージョンは [mise](https://mise.jdx.dev/) で管理する。
`.mise.toml` にパッチバージョンまで固定し、ローカルと CI で同じバージョンを使う。

```bash
brew install mise
echo 'eval "$(mise activate zsh)"' >> ~/.zshrc   # 初回のみ。新しいシェルから有効
mise install                                     # .mise.toml のツールを導入
mise exec -- lefthook install                    # commit の前に、secret と web の整形を確かめるフックを入れる
git config blame.ignoreRevsFile .git-blame-ignore-revs   # 全体を整形したコミットを、blame で飛ばす
```

### 起動

**ログインは、ローカルでも dev の Cognito を使う**（[ADR-0016](adr/0016-authenticate-with-cognito-managed-login.md)）。
先に `.env` を作り、`AUTH_*` を埋める（書き方は `.env.example`）。無いと、docker compose もアプリも起動しない。
インターネットにつながっていないとログインできない。

```bash
cp .env.example .env
cd infra/terraform/envs/dev
terraform output -raw auth_issuer; terraform output -raw auth_client_id; terraform output -raw auth_client_secret
```

**アプリ一式をコンテナで動かす**（動作確認・デモ向け）。

```bash
docker compose up                                             # http://localhost:3000
```

**アプリをホストで動かす**（開発向け）。依存サービスだけをコンテナで起動する。`.env` をシェルに読み込んでから起動する。

```bash
docker compose up -d postgres localstack
set -a && source .env && set +a
SPRING_PROFILES_ACTIVE=dev,migrate ./gradlew :services:quiz-service:bootRun   # マイグレーションとシードを流して終わる
SPRING_PROFILES_ACTIVE=dev ./gradlew :services:quiz-service:bootRun
pnpm --filter web dev                                         # http://localhost:3000
```

**アプリは起動時にマイグレーションしない。** マイグレーションを足したら、2 行目を流し直す（[マイグレーション](#マイグレーション)）。

2 つを同時に動かすとポートが重なる。ホスト側のポートは `.env` で変えられる（`.env.example` を参照）。

フロントは `/api` をバックエンドへ中継する（`src/proxy.ts`）。ブラウザからは同一オリジンに見えるため、
CORS の設定は要らない。中継先は `API_ORIGIN` で変えられる（既定は `http://localhost:8080`）。
**中継先は実行時に読む。** `next.config.ts` の rewrites はビルド時に固定されるため使わない。
同じイメージを環境ごとに使い回すため。
AWS では Amplify Hosting がソースからビルドする。SSR の実行時には環境変数が渡らないため、
ビルドの中で `.env.production` に書き出す（[ADR-0012](adr/0012-serve-frontend-on-amplify-hosting.md)）。

### モバイルアプリ

`apps/mobile` は Expo（managed）の一般ユーザー向けアプリ（[ADR-0032](adr/0032-build-mobile-app-with-expo-and-sign-in-through-system-browser.md)）。
**API Gateway を直接呼ぶ**ため、ローカルの一式ではなく dev か prod につなぐ。ログインも、つなぐ先の Cognito（アプリ用のクライアント）を使う。

```bash
cp apps/mobile/.env.example apps/mobile/.env   # 値は infra/terraform/envs/<環境> の terraform output から（.env.example）
pnpm --filter mobile start                     # i で iOS のシミュレータの Expo Go に開く
```

**つなぐ先は、アプリの中で切り替えられる**（DEV-208）。`.env` に dev と prod の両方を入れたときだけ、ログインの画面とテナントの画面に切り替えのボタンが出て、ヘッダーの右にいまのつなぐ先が出る。片方だけなら、その環境に固定する。

- 選んだつなぐ先は端末に覚える。まだ選んでいなければ prod につなぐ（止まらないので待たない）
- **ログインの状態は、つなぐ先ごとに持つ。** User Pool が違うので、トークンを持ち越さない。切り替えて戻れば、前のログインのまま入れる
- 切り替えると、取った応答を捨て、最初の画面から始め直す。テナントはつなぐ先ごとに別
- **テナントの画面は、ログインしているときだけ開ける**（`_layout.tsx` の `Stack.Protected`。DEV-210）。切り替えたときと、401 でログインの状態を捨てたときは、開いていた画面を閉じて最初の画面に戻る。
  残すと、トークンを付けずに API を呼び続け、エラーだけが並ぶ（DEV-210 で、テナントのトップから切り替えて起きた）
- 呼んでいる途中で切り替わっても、始めたつなぐ先のトークンで呼び、そのつなぐ先の状態だけを書き換える（`lib/auth/client.ts`）
- prod の Cognito は、アプリのスキーム（`quizapp://`）からしかログインさせない。Expo Go でつなぐのは dev だけ

**管理者には、テナントのトップに「クイズを管理する」が出る**（DEV-216。[ADR-0037](adr/0037-build-quiz-admin-screens-in-mobile-app.md)）。アプリの管理の画面は、クイズだけ。一覧、絞り込み、正答率の低い順、削除、作成と編集（DEV-227）がある。

- 作成と編集は、web と同じ規則で確かめる（`lib/admin/quiz-form.ts`）。下書きと公開でボタンを分け、押したほうの状態で検証する
- 解説の図は描かず、選ばない。`figure:` の行は文字のまま残る。**解説から図の行を消しても、図は消さない**（web は保存のあとに消す。DEV-168）。図の一覧に残るので、web で消す
- 解説のプレビューに図は出ない

- 入口を出すのは管理者（`admin`）だけ。見た目のためで、権限は API が確かめる
- `lib/admin/` は web の `lib/admin/` から写したもの。定義に表れない規則を変えるときは、両方を直す

**管理者には、テナントのトップに「管理画面を開く（web）」も出る**（DEV-215。ADR-0032 の追記）。アプリに作らない管理（カテゴリ、図、削除済み一覧、招待、取り込みなど）は、端末のブラウザで、いまのつなぐ先の web の管理画面（`/t/{slug}/admin`）を開いて行う。

- **web のログインは、アプリとは別。** 初めて開くときは、ブラウザでログインが要る。一度ログインすれば、ブラウザの Cookie が残るあいだは入れる
- `.env` の `EXPO_PUBLIC_*_WEB_ORIGIN`（結果の共有と同じ値）が空なら、ボタンは出ない

**ログインするときは、アプリを `exp://127.0.0.1:8081` で開く。** 既定では Mac の LAN の IP で開き、ログインの戻り先が Cognito に登録したものと合わない。
`--localhost` は使えない。Metro が IPv6 の `[::1]` でしか待たず、シミュレータから `127.0.0.1` につながらない。

```bash
EXPO_PACKAGER_PROXY_URL=http://127.0.0.1:8081 pnpm --filter mobile start   # アプリに渡す URL を 127.0.0.1 にする
xcrun simctl openurl booted exp://127.0.0.1:8081                           # シミュレータの Expo Go で開く
```

- iOS のシミュレータには Xcode が要る。シミュレータに合う版の Expo Go は、Expo の CLI が入れる
- Expo Go の戻り先は `exp://127.0.0.1:8081/--/auth/callback`。Cognito に登録してあるのはこれと `quizapp://` だけで、**実機の Expo Go からはログインできない**（LAN の IP が戻り先になる）
- dev の quiz-service が止まっていると（[ECS](#ecsquiz-service)）、API は 500 か 503 を返す。案内の「サーバーを起動する」で起こせる（DEV-209。`lib/wake.ts`）。prod では出さない。
  web と違い、押したことは端末に覚えない。アプリを開き直すと、また押せる（押しても、タスクは 1 つより増えない）
- **Expo の SDK は、公開から 7 日たった版を使う**（`minimumReleaseAge`）。SDK と同時に出る React Native の版も同じ。上げるときは、`pnpm --filter mobile exec expo install --check` で SDK が求める版を確かめる。
  `--check` と `expo-doctor` は最新のパッチ版を求めるので、7 日たっていないパッチ版との差は出たままでよい。`expo install --fix` も最新を入れようとして止まるので、`expo` の `bundledNativeModules.json` の版を手で揃える
- **Xcode 27（iOS 27 の SDK）でビルドするには、Expo SDK 58 以上が要る**（DEV-221）。iOS 27 の SDK は UIScene を必須にしていて、対応していないアプリは起動した直後に落ちる（`_UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption`）。
  SDK 58 の `expo prebuild` は `SceneDelegate.swift` と `UIApplicationSceneManifest` を作る。SDK を上げたら、`ios/` と `android/` を消して作り直す
- **ヘッダーは透かさない**（`_layout.tsx` の `headerTransparent: false`。DEV-221）。SDK 58 の iOS 26 以降は、既定でヘッダーが透明になり、内容がその裏に潜る
- `expo prebuild` と `expo run:ios` は `package.json` の `ios` と `android` のスクリプトを書き換える。コミットしない
- React の型（`@types/react`）は web と同じ版にする。Amplify は依存を 1 か所にまとめて入れるため（`nodeLinker: hoisted`）、版が違うと web のビルドが型の食い違いで落ちる

**自分の端末には、ストアを通さずに入れる**（DEV-210。ADR-0032 の追記）。Release のビルドで、JavaScript をアプリの中に入れるので、Metro も Mac も要らない。
`.env` に dev と prod の両方を入れてビルドすれば、端末の中で切り替えられる。

**iPhone** は、Xcode と無料の Apple ID（Personal Team）で署名して入れる。Apple Developer Program（年 99 ドル）は要らない。

```bash
brew install cocoapods                                    # 初回だけ
pnpm --filter mobile device:ios                           # つないでいる iPhone に入れる（DEV-246）
IOS_DEVICE=<iPhone の ID> pnpm --filter mobile device:ios  # iPhone が複数つながっているとき
```

- `device:ios`（`apps/mobile/scripts/install-ios-device.sh`）は、ペアリングした iPhone を探し、`expo run:ios --configuration Release --no-bundler` で入れる。
  入れたあとに開けないときの対処も、失敗したときに出す
- **Claude Code の `!` からは流さない。** サンドボックスの中では Xcode の DerivedData に書けず、途中で落ちる。自分のターミナルで流す
- **パスに日本語などを含む clone や worktree では流せない。** CocoaPods の pod install が落ちる（`incompatible character encodings`）。スクリプトは先に止める
- **Xcode の「推奨の設定に更新」で入る `ENABLE_USER_SCRIPT_SANDBOXING = YES` は、スクリプトが NO に戻す。** YES のままだと、JS を入れるビルドのスクリプトが `Operation not permitted` で落ちる

- 初回だけ、次の準備が要る
  - Xcode の Settings → Accounts に Apple ID を足す
  - iPhone で「デベロッパモード」をオンにする（設定 → プライバシーとセキュリティ。Xcode につないだあとに出る）
  - `.env` の `APP_ID` と `APPLE_TEAM_ID` を埋める（`.env.example`）
  - 一度 `expo prebuild --platform ios` で `ios/` を作り、Xcode で `ios/Quiz.xcworkspace` を開く。Signing & Capabilities で Personal Team を選び、エラーが出ていれば「Try Again」を押す。
    アプリの ID が Apple に登録され、署名のプロファイルができる。コマンドラインの xcodebuild からは Xcode の Apple ID が見えず、ここだけは画面で行う
  - 入れたあと、iPhone の 設定 → 一般 → VPN とデバイス管理 で、自分の Apple ID を「信頼」する。しないと開けない
- **アプリの ID（`APP_ID`）は、Apple の中で重ならないものにする。** 既定の `com.quizapp.mobile` はほかの人が登録していて、使えない（`Failed Registering Bundle Identifier`）。
  `io.github.<GitHub の名前>.quiz` のように、自分の名前を入れる。Android の決まりに合わせ、英小文字・数字・ドットだけにする
- **無料の Apple ID の署名は、7 日で切れる。** 切れるとアプリが開かなくなる。`device:ios` を流し直せば入れ直せ、端末に覚えたログインの状態とつなぐ先は残る
- 無料の Apple ID で入れられるアプリは、同時に 3 つまで。アプリの ID も、7 日に 10 個までしか作れない。ID は頻繁に替えない
- `ios/` と `android/` は、ビルドのたびに `app.config.ts` から作る生成物で、リポジトリに入れない（`.gitignore`）。`app.config.ts` を変えたら、`expo prebuild --clean` で作り直す

**Android** は、EAS のビルド（Expo のクラウド）で APK を作り、端末に直接入れる。Android Studio も Google Play も要らない。

```bash
cd apps/mobile
npx --yes eas-cli@25.3.0 login                                                  # 初回だけ。Expo のアカウント
npx --yes eas-cli@25.3.0 build -p android --profile device                      # 終わると APK の URL と QR コードが出る
```

- ビルドの設定は `eas.json` の `device`（`distribution: internal` で APK を作る）。EAS のプロジェクトは `app.config.ts` の `owner` と `extra.eas.projectId`
- **つなぐ先とアプリの ID は、EAS の環境変数（preview）から渡す。** `.env` はリポジトリに入れないので、EAS には上がらない。
  `.env` の `EXPO_PUBLIC_*` と `APP_ID` を、同じ名前で入れておく（`eas env:create --environment preview --visibility plaintext`）。`.env` を変えたら、こちらも直す
- 署名の鍵は、初回のビルドで EAS が作って持つ。同じ鍵で作り直せば、上書きして入れられ、端末に覚えたログインの状態とつなぐ先は残る
- 端末では、出た URL をブラウザで開いて APK を落とし、開いて入れる。初回は、ブラウザに「不明なアプリのインストール」を許す
- 署名の期限はない。ビルドは無料の枠（月 15 回）の中で行う（ADR-0032）
- **ログインとログアウトの戻り先（`quizapp://auth/…`）は、画面を開かない**（`app/+native-intent.ts`）。Android では戻り先がアプリへのリンクとしても届き、
  そのままだと Expo Router が同じ名前の画面を探して「Unmatched Route」を出す。iOS はブラウザの画面が戻り先を受け取るので起きない

**解説の規則は web と同じ**（DEV-175）。生の HTML は文字として出し、画像は解説図（`figure:`）だけを出す。

- 何を出してよいかは `lib/markdown.ts` が決める。web と同じパーサ（remark と GFM、改行）で構文木にし、出してよいものだけを画面の部品に渡す。
  部品（`components/markdown.tsx`）は、渡されたものを写すだけにする。性質は `markdown.test.ts` が、web の `markdown.test.tsx` と同じ観点で確かめる
- リンクにするのは `http:`、`https:`、`mailto:` と図だけ。web はブラウザが相対の URL を解決するが、アプリには解決する先がない
- **図は、API をトークン付きで呼び、署名付き URL へのリダイレクトをたどって中身を取る**（`followFigure`）。画像の部品はトークンを付けられない
- **SVG は WebView の中で `<img>` として描く**（`lib/svg.ts`）。draw.io の SVG は HTML のラベルを `foreignObject` で持ち、SVG を自前で描くライブラリでは描けない。
  WebView の JavaScript は切り、配信のときと同じ CSP を付ける。PNG と JPEG は、React Native の画像の部品で描く
- 図を押すと、図そのもの（PDF なら PDF）をシステムのブラウザの画面で開く。`HEAD` でリダイレクトをたどり、署名付き URL だけを取る。PDF を開く前に、中身まで落とさない
- テンポモードは、`FlatList` を 1 画面ずつ止まる設定（`pagingEnabled`）で縦に並べる（DEV-203）。指の動きは自分で組まない。
  1 画面に収まらない問題は、ページの中で送る。送りきったあとに次のページへは移らないため、「次へ」のボタンを置く
- 中断した挑戦は、テナントのトップと出題の条件の画面から続きを解ける。web で始めたものも出る（DEV-176）。
  方式（学習 / 模試 / テンポ）はサーバーに保存しないため、アプリで始めた挑戦に限り、端末（`expo-secure-store`）に覚える。ほかは学習モードで再開する
- **所属するテナントと出題できるカテゴリの一覧は、端末に置く**（DEV-234。`lib/stored-queries.ts`、`lib/query-store.ts`）。
  アプリを開くと先に置いた分を出し、裏で読み直す。デプロイの直後や dev が止まっているときも、2 回目からは一覧を待たずに選べる。読み直しに失敗したら、置いた分の上にエラー（dev なら起こすボタン）を出す
  - 置くのはこの 2 つだけ。挑戦・履歴・復習のように操作で変わるものは、古いまま出すと操作を誤らせるため置かない
  - つなぐ先ごとに 1 つのファイルをキャッシュのディレクトリ（`expo-file-system`）に置き、利用者（アクセストークンの `sub`）を添える。別の利用者には読ませず、ログアウトと 401 のときに消す
  - 7 日より前に読んだ分と、形が API の定義（Zod）と合わない分は捨てる。置き方を変えたら `STORED_VERSION` を上げる
  - オフラインで解くことはしない。採点はサーバーが行い、正解を端末に渡さないため（出題 API は正解を含まない）
- 結果の共有は、web のサーバーにリンクを作らせ、OS の共有のシートで渡す（DEV-212。[フロントエンド](#フロントエンド)の共有した結果）。
  web の origin（`EXPO_PUBLIC_*_WEB_ORIGIN`）を入れたビルドでだけ、ボタンを出す。カードの画像を画像のまま渡すのは web だけ
- web にあってアプリにないもの: 出題対象（間違えた問題など）の選択、あとで見直す印、間違えた問題の解き直し、学習の記録（連続日数とカレンダー）、ランキング

### コンテナイメージ

| イメージ | Dockerfile | 備考 |
| --- | --- | --- |
| quiz-service | `services/quiz-service/Dockerfile` | 依存・ローダー・アプリを層に分けて置く。コードだけの変更で依存の層を送り直さない。ビルドの段でも、Gradle の依存を先に取ってレイヤーに置く（[CI](#ci)） |
| web | `apps/web/Dockerfile` | Next.js の standalone 出力。`node_modules` を丸ごと持たない |

どちらもビルドコンテキストはリポジトリのルートで、root 以外の利用者で動く。
quiz-service は Phase 2 の ECS でも同じイメージを使い、環境の違いは環境変数で渡す（[ECS](#ecsquiz-service)）。
AWS では arm64（Graviton）で動かす。Mac（Apple シリコン）でビルドしたイメージがそのまま使える。
web のイメージはローカル用。AWS では Amplify Hosting がソースからビルドする。

ヘルスチェックは `GET /actuator/health`。**DB には問い合わせない。**
ECS のコンテナのヘルスチェックが定期的に叩くと、Aurora Serverless v2 の自動一時停止（min 0 ACU）が発動しなくなるため。

**`dev,migrate` で流すと、デモ用のシードが入る。** `dev` を付けないとカテゴリもクイズも空のまま立ち上がる。
シードは Flyway の repeatable マイグレーション（`db/seed/`）で、`dev` のときだけ locations に加わる。

`docker compose up` で起動するもの。

| サービス | ポート | 備考 |
| --- | --- | --- |
| web | 3000 | Next.js |
| quiz-service | 8080 | `dev` プロファイル。migrate が成功してから起動する |
| migrate | なし | quiz-service と同じイメージを `dev,migrate` で起動する。マイグレーションとシードを流して終了する |
| PostgreSQL | 5432 | ユーザー / パスワード / DB 名はすべて `quiz` |
| LocalStack | 4566 | S3 / EventBridge / SQS / Secrets Manager / Lambda / SSM / DynamoDB。起動のたびに解説図のバケットと、イベントのバスを作る（中身は再起動で消える）。notification-service は手で載せる（[通知](#通知notification-service)） |

PostgreSQL は本番の Aurora とメジャーバージョンを揃えて 16 系を使う（min 0 ACU は 16.3 以降が前提）。
タイムゾーンは本番との差異を減らすため UTC に固定している。

ローカルの認証情報は開発専用のため、値を直接 `docker-compose.yml` に記載している。

### マイグレーション

**アプリは起動時にマイグレーションしない。** スキーマ所有者（DDL の権限）の認証情報をアプリに持たせないため。
同じイメージを `migrate` プロファイルで起動すると、マイグレーションだけを流して終了する。HTTP は受けない。

| 起動するもの | プロファイル | 接続するロール |
| --- | --- | --- |
| アプリ | `dev` / `prod` など | `quiz_app`（読み書きのみ。行レベルセキュリティが効く） |
| マイグレーション | `migrate`。シードも流すなら `dev,migrate` | `quiz`（スキーマ所有者） |

AWS では、デプロイでサービスを入れ替える前に、ECS の単発タスクとして流す。
**DB に流れるもの（マイグレーション、シード、Flyway の設定）が、dev で動いているものから変わっていなければ飛ばす**（[デプロイ](#デプロイ)）。
失敗すると終了コードが 0 以外になり、デプロイはそこで止まる。
AWS ではパスワードを使わず、IAM 認証で接続する（[Aurora](#aurora)）。
所有者（`quiz`）として接続する権限（`rds-db:connect`）は、この単発タスクのロールにだけ与える。
AWS の dev はデモに使うため `dev,migrate` でシードも流す。本番で `dev` を付けると `SeedDataGuard` が止める。

見送った方式。

- **アプリの起動時に流す**: アプリが DDL の権限を持ち続ける。タスクが複数あると、起動のたびにそれぞれが流そうとする
- **GitHub Actions から流す**: Runner からプライベートサブネットの Aurora へ届く経路が要る

**マイグレーションは、1 つ前のアプリと両立させる。**
デプロイ中は新旧のタスクが同時に動き、マイグレーションは新しいタスクより先に流れる。
古いタスクが使っている列を消したり名前を変えたりすると、入れ替わるまでの間、古いタスクが壊れる。

- 列やテーブルの追加は 1 回で行う。`NOT NULL` の列には既定値を付ける。古いタスクはその列を知らずに `INSERT` する
- 削除と名前の変更は 2 回に分ける。先にアプリが使わないようにしてリリースし、次のリリースで消す

**番号は、develop にあるどれよりも大きくする。** 並行するブランチで番号がぶつかったら、後からマージする側が付け直す。
develop の最大より小さい番号を後から足すと、dev ではすでに先の番号まで流れているため、Flyway が検証で止まる（順番を飛ばしたマイグレーションは流さない）。
CI は空の DB から流すので、この失敗は dev へのデプロイまで分からない。

**テナント配下の行を入れるマイグレーションは、先に `app.tenant_id` を設定する**（`set_config('app.tenant_id', ..., true)`。シードを参照）。
Aurora の `quiz` はスーパーユーザーではなく、`FORCE ROW LEVEL SECURITY` によって所有者にもポリシーが効く。
ローカルとテストの `quiz` はスーパーユーザーで RLS を素通りするため、設定を忘れても手元では気づけない。
`DemoSeedTest` は、RLS の対象になる `quiz_app` でシードを流して確かめている。

テストだけは、コンテキストの起動時に流す（`TestPostgres`）。手順を 1 つにするため。
「アプリは流さない」「migrate は流して HTTP を受けない」は `MigrationProfileTest` が確かめる。

### シードデータ

`dev,migrate` で流すと、次が入る。
**アプリの仕様ではなくサンプル**であり、スキーマやロジックはこの内容に依存しない。

| 種類 | `demo`（デモ） | `geo-club`（地理の勉強会） |
| --- | --- | --- |
| カテゴリ | AWS の最新情報（AI の下書きの入れ先。シードではクイズを入れない） | 世界の首都 |
| 難易度 | 1 つ（ニュース） | 1 つ |
| クイズ | なし。**デモのクイズは、デモのパック（`content/demo/`）から流す**（[クイズのパック](#クイズのパック)） | 公開 3 問 |

デモのパックは、この順に並ぶ（[クイズの書き方](content-guide.md#デモの題材)）。身近な雑学の5カテゴリ（お菓子・飲み物、身近なブランド、映画・エンタメ、コンビニ・外食、ネット・SNS）、
一般教養の11カテゴリ（世界の地理、身近な科学、図形とひらめき、数と確率、単位と計算、日本と世界の歴史、ことばの由来、宇宙と天気、太陽系、生き物のふしぎ、からだのしくみ）、最後に入口の「まずは5問」（DEV-224）。
17 カテゴリ・147 問（「まずは5問」の 5 問は、ほかのカテゴリの問題を写したもの）。図の入った問題は 10 カテゴリにあり、数と確率・単位と計算・太陽系と、お菓子・飲み物・身近なブランド・映画・エンタメ・まずは5問にはない。
難易度は、身近な雑学が「やさしい / ふつう」、一般教養が「やさしい / ふつう / むずかしい」（数と確率・単位と計算・太陽系は「ふつう」だけ）。
ローカルでは、E2E（と画面の撮影）を流すと、テストの前にデモのテナントへ流れる。手で流すときは [クイズのパック](#クイズのパック) の手順で流す。

以前のシードが入れた技術のカテゴリ（AWS / インフラ、認証認可、イベント駆動設計、Web アプリの技術スタック）は、すでに入っている DB では、配下の難易度とクイズごとゴミ箱へ移す（DEV-188）。

2 つ目のテナントは、テナントの選択と、テナントごとにロールが違うことを見せるためにある。
利用者は所属の数が 0 / 1 / 2 の 3 人で、`/` の出し分けをすべて試せる（[最初の管理者](#最初の管理者)の表）。
**シードの利用者のままではログインできない。** 使うときは、自分のメールアドレスを割り当てる（[最初の管理者](#最初の管理者)）。

ほかに、スモークテスト専用のテナント `smoke` と、その管理者が入る（`db/smoke/R__smoke_data.sql`）。
**デモのシードとは置き場所を分けている**（DEV-133）。dev は `dev` のプロファイルで、デモのシードと両方を入れる。
管理者はメールアドレス（`smoke@example.com`）だけで登録してあり、同じアドレスの Cognito の利用者（Terraform が作る）が最初にログインしたときに結び付く。
カテゴリやクイズはテストが作って消すため、シードでは入れない。

**デモのテナントの土台は、dev と prod の両方に入れる**（`db/demo/R__demo_base.sql`。DEV-191）。デモのテナント、共有のデモのアカウント、デモのテナントの管理者（運用者）だけを入れる。
dev だけのもの（2 つ目のテナント、所属の数を試す利用者、AI の受け箱）は `db/seed/R__demo_data.sql` に残す。Flyway の repeatable は説明の順に流れ、土台（demo base）が先に流れる。

| 環境 | プロファイル | 入るもの |
| --- | --- | --- |
| dev | `dev,migrate` | デモのシード、デモのテナントの土台、スモークテストのテナント（`application-dev.yml`） |
| prod | `prod,smoke,demo,migrate` | デモのテナントの土台、スモークテストのテナント（`application-demo.yml`） |

**複数のプロファイルが `spring.flyway.locations` を書くと、後のプロファイルが上書きする**（足し合わされない）。そのため、`demo` のプロファイルは `smoke` の分も持ち、`smoke` より後に並べる。

デモのテナントの管理者（運用者）は、メールアドレスだけで登録してある。同じアドレスで Cognito にサインアップし、最初にログインしたときに結び付く（[最初の管理者](#最初の管理者)）。
デモのパックは、この管理者のトークンで流す（[クイズのパック](#クイズのパック)）。

**見に来た人が試すための、共有のデモのアカウント**（`demo@example.com`）も入る（DEV-104）。デモのテナントの見学者で、クイズを解けて、管理画面を読める。クイズは変えられない（[ADR-0035](adr/0035-let-shared-demo-account-view-admin-screens-read-only.md)）。
スモークテストの管理者と同じく、メールアドレスだけで登録してあり、同じアドレスの Cognito の利用者（Terraform が作る）が最初にログインしたときに結び付く。
共有のアカウントなので、回答の履歴は見た人同士で共有される。**ランキングには参加できず、10 分以上答えていない解きかけは、次に始めたときに破棄する**（`core.users.shared`。[ADR-0029 の追記](adr/0029-let-visitors-sign-in-as-shared-demo-account-without-login-screen.md#追記dev-254)）。
**テナントは作れない**（`core.users.shared`。[ADR-0028](adr/0028-let-signed-in-users-create-their-own-tenant.md)）。管理を試すには、自分のアカウントでサインアップする。

同じ内容を何度流しても増えない。repeatable マイグレーションは**内容を変えるたびに再実行される**ため、
識別子を固定して `ON CONFLICT DO NOTHING` で入れている。

### クイズのパック

クイズは、図ごと「パック」にまとめて、アプリの API で流し込む（[ADR-0034](adr/0034-keep-quiz-content-as-packs-and-load-through-api.md)、DEV-186）。
書き方は[クイズの書き方](content-guide.md)にある。

```
<パック>/pack.json            カテゴリと難易度
<パック>/quizzes/*.json        クイズの配列（一括取り込みの JSON と同じ項目）。ファイルの分け方は自由
<パック>/figures/<名前>.drawio と <名前>.svg
```

解説の中では、図をファイルの名前で指す（`![代替テキスト](figure:tcp-handshake)`）。名前は小文字・数字・ハイフン。

**draw.io のラベルは、HTML にしない**（スタイルに `html=1` を付けない。改行は `&#xa;`）。HTML のラベルは、SVG に代わりの PNG が入り、1 枚が 150〜250 KB になる。文字のラベルなら 5 KB ほど。
書き出しは明るい配色に固定し（`--theme light`）、フォントは埋め込まない（`export-svg.sh`）。

```bash
tools/content/export-svg.sh <パック>       # .drawio を SVG に書き出す（draw.io のデスクトップのアプリが要る）。SVG も commit する

cd infra/terraform/envs/dev
export ACCESS_TOKEN=$(../../../../tools/content/token.sh <自分のメールアドレス>)   # パスワードを聞かれる。トークンの期限は 1 時間
cd -

node tools/content/load.ts <パック> --api http://localhost:8080 --tenant <slug> --dry-run   # 何を作るかだけを出す
node tools/content/load.ts <パック> --api "$(cd infra/terraform/envs/dev && terraform output -raw quiz_service_url)" --tenant <slug>
```

macOSでは、初回にログイン状態をキーチェーンへ保存し、以後はプロファイルを指定して使える（[ADR-0036](adr/0036-cache-content-tool-sessions-in-macos-keychain.md)）。Xcode Command Line Toolsが必要で、初回にmacOSのアクセス許可を求められる場合がある。

```bash
# 初回と更新トークンが切れたとき。devの値はTerraformの名前付き出力から取る
node tools/content/auth.ts login --profile dev --region ap-northeast-1 \
  --client-id "$(cd infra/terraform/envs/dev && terraform output -raw auth_mobile_client_id)" \
  --api "$(cd infra/terraform/envs/dev && terraform output -raw quiz_service_url)" \
  --email <自分のメールアドレス>

# 2回目以降はパスワード入力なし。トークンが必要なら自動更新する
node tools/content/load.ts content/demo --profile dev --tenant demo --dry-run
node tools/content/load.ts content/demo --profile dev --tenant demo

# 秘密を表示しない状態確認と、Cognitoでの失効を含むログアウト
node tools/content/auth.ts status --profile dev
node tools/content/auth.ts logout --profile dev
```

prodは`--profile prod`とprodのTerraform出力で別に登録する。保存するのはトークンと接続先で、パスワードは保存しない。既存のCognito設定では更新トークンが初回ログインから30日で切れるため、そのときは再ログインする。接続先の取り違えを防ぐため、`--profile`と`--api` / `ACCESS_TOKEN`は併用しない。シェルに以前の`ACCESS_TOKEN`が残っている場合は`unset ACCESS_TOKEN`で外す。

認証情報はmacOSのキーチェーンだけに置く。生成したキーチェーン用実行ファイルとコンパイルキャッシュは`tools/content/tmp/`（Gitの無視対象）に置き、秘密を含めない。macOS以外やCIでは従来の`ACCESS_TOKEN`方式を使う。

- **流すのは、そのテナントの管理者。** 自分の Cognito の利用者でトークンを取る（スモークテストと同じ `InitiateAuth`）。パスワードは画面に出さず、トークンは平文ファイルに残さない。macOSではキーチェーンへの保存を選べる（ADR-0036）
- ローカルの API も、dev の Cognito のトークンを受け付ける。ローカルに流すときも、同じトークンでよい
- カテゴリと難易度がなければ作る。図は、原本（`.drawio`）が同じ図があれば使い回す
- **カテゴリは、パックの順に並べ直す。** 新しいカテゴリは一覧の最後に付くため。パックにあるカテゴリが占めている位置の中だけで並べ替え、パックにないカテゴリの位置は変えない。
  画面で並べ替えても、パックにあるカテゴリどうしの順は、次に流したときにパックの順へ戻る（DEV-230）
- **クイズは、カテゴリと問題文が同じものを入れない。** 何度流しても増えない。問題文を直すと、別の問題として入る
- `--update`: あるクイズのうち、パックと違うもの（解説、選択肢、難易度、状態）をパックのとおりに直す。付けなければ、画面で直したものを上書きしない
- `--prune`: パックのカテゴリにあって、パックにないクイズを消す（ゴミ箱に入る）
- 作ったものは、作ったそばからログに出す。途中で止まっても、どこまで入ったかが分かる。流し直せば、残りだけが入る
- 図の作成と一括取り込みは、利用者ごとの流量の上限（重い操作は 1 分に 20 件）に掛かる。429 が返ると `Retry-After` の秒だけ待ってやり直す
- **dev のデモのパックを変えたら、マージのあとに手で流す。** デプロイでは流さない（CI に管理者のトークンを持たせないため。ADR-0034）。
  デモは見に来た人が見るものなので、`--update --prune` を付けて、パックと同じ状態にする
- E2E と画面の撮影は、テストの前に、ローカルのデモのテナントへデモのパックを流す（`tests/e2e/support/demo-pack.ts`）。パックに誤りがあれば、ここで止まる
- 自分で作ったテナントには、クイズと図の数に上限がある（ADR-0028）。上げるときは [Runbook](runbook.md#テナントの上限を変える)
- npmの依存を持たない。Node が型を消してそのまま動かす（`node --test 'tools/content/*.test.ts'` でテストを流す）。コンストラクタの引数でフィールドを作る書き方など、型を消すだけでは動かない書き方は使えない

#### デモのクイズを増やす

デモのクイズは、人が書くパック（`content/demo`）で増やす（DEV-256）。AI の下書き（[技術ニュースからの下書き](#技術ニュースからの下書き)）は dev だけで作り、prod へは持ち込まない（[ADR-0031](adr/0031-draft-quizzes-from-official-tech-news-with-bedrock.md) の「追記（DEV-256）」）。
決まった周期は置かず、まとまった数（1 つの題材で 8〜20 問ほど）ができたら流す。

1. **題材を選ぶ。** [クイズの書き方](content-guide.md#デモの題材)の方針（身近な雑学を先に）に沿う。新しいカテゴリは、パックの同じまとまりの中に足す
2. **パックに書き、PR にする。** 1 問ごとに、正解の根拠・誤答の理由・出典を解説に書く。E2E がローカルのデモのテナントにパックを流すので、パックの誤りは CI で止まる
3. **マージのあと、prod に流す。** 先に `--dry-run` で作るものだけを確かめる。足すだけなら `--update` / `--prune` は付けない。直す・消すときは、`--dry-run` で差分を見てから付ける
4. **流したあと、prod の API から読み戻す。** 足した問題が原稿どおりで、ほかの問題が変わっていないことを確かめる
5. **dev にも流す**（`--update --prune`。上の「dev のデモのパックを変えたら」）
6. **[デモクイズの投入記録](content-imports.md)に残す。** 足したファイルと数、確かめたこと、流した環境

```bash
node tools/content/load.ts content/demo --profile prod --tenant demo --dry-run
node tools/content/load.ts content/demo --profile prod --tenant demo
node tools/content/load.ts content/demo --profile dev --tenant demo --update --prune
```

dev の AI の下書きは、dev の管理画面で、確かめられるときに確かめて公開する。確かめない間は 30 件で止まり、費用もかからない。

### 認証

ログインは Cognito の Managed Login で、パスワードとパスキーを使う（[ADR-0016](adr/0016-authenticate-with-cognito-managed-login.md)）。

```
ブラウザ → web（/auth/login）→ Managed Login → web（/auth/callback）→ トークンを暗号化して HttpOnly の Cookie に置く
ブラウザ → web の proxy（Cookie からアクセストークンを取り出して Authorization に付ける）→ quiz-service（JWT を検証する）
```

**アプリの利用者の ID は Cognito から切り離す。** `core.users.id` がアプリの ID で、Cognito の `sub` は `external_id` に入る。
初めてのアクセストークンが届いたとき、バックエンドが利用者を作り、確認済みのメールアドレスを Cognito の `GetUser` で取って持つ。
OIDC の userinfo は使わない。API で取ったトークン（スモークテスト）は `openid` のスコープを持てず、userinfo が受け付けない。
認証の方式を替えても、回答の履歴と所属が残る。

**ロールと所属はトークンでは決まらない。** `core.tenant_members` から引く。ロールを切り替えたいときは所属行を変える。

```sql
UPDATE core.tenant_members SET role = 'member'
WHERE user_id = '67d6db5a-9721-5d2e-b6ca-c39b2a9ba1ab';
```

バックエンドが確かめるのは、署名（発行者の JWKS）、発行者、期限、アクセストークンであること（`token_use`）、
web かモバイルアプリのクライアントに発行されたこと（`client_id`。[ADR-0032](adr/0032-build-mobile-app-with-expo-and-sign-in-through-system-browser.md)）。Spring Security のリソースサーバーは使わず、JWT の検証の部品だけを使う。
フィルタが前に立つと、401 の応答がアプリの形（RFC 9457）にならず、認可の判定も二重になるため（`auth/AccessTokens.kt`）。

同じメールアドレスの利用者が、すでに別の Cognito の利用者に結び付いているときは、401 で拒否する（Cognito で利用者を作り直したときなど）。
別の利用者として作ると、所属と履歴が黙って分かれる。結び直すときは `external_id` を書き換える。

#### 最初の管理者

運用者がテナントを作るとき（シード、運用の手順）に、最初の管理者を入れる手順。**メールアドレスだけを持つ利用者に、所属を付けておく。**
ログインした人が画面から作ったテナントでは要らない。作った人が、そのまま管理者として所属する（[ADR-0028](adr/0028-let-signed-in-users-create-their-own-tenant.md)）。
招待は招待した管理者を記録するため、管理者のいないテナントでは作れない。
ADR-0016 の「運用の手順で入る」は、この事前の登録で行う。2 人目からは、この人が画面から招待する（[招待](#招待)）。
同じアドレスで Cognito にサインアップし、最初にログインしたときに結び付く。

シードのデモ管理者を自分にする例（ローカルは `docker compose exec postgres psql -U quiz`、AWS は [Data API](#aurora)）。

```sql
UPDATE core.users SET email = '<自分のメールアドレス>', external_id = NULL
WHERE id = '67d6db5a-9721-5d2e-b6ca-c39b2a9ba1ab';
```

すでにログインしたあと（自分の利用者ができている）なら、自分の利用者に所属を足す。

```sql
INSERT INTO core.tenant_members (tenant_id, user_id, role)
SELECT t.id, u.id, 'admin' FROM core.tenants t, core.users u
WHERE t.slug = 'demo' AND lower(u.email) = lower('<自分のメールアドレス>');
```

| 利用者 | ID | 所属 |
| --- | --- | --- |
| デモ管理者 | `67d6db5a-9721-5d2e-b6ca-c39b2a9ba1ab` | `demo`（管理者）、`geo-club`（一般ユーザー） |
| デモ利用者 | `957d085e-3b87-5fa7-9283-5eb6229216b1` | `demo`（一般ユーザー） |
| デモ未所属 | `7918a5c2-30ee-56c8-b76c-57c6a79774e3` | なし |
| デモのアカウント | `0b66aaf5-727d-5da9-bf87-6756dff5b046` | `demo`（見学者）。Cognito の `demo@example.com` が最初にログインしたときに結び付く |
| 運用者 | `d3c1f1a2-6b0e-5f4c-9a7d-2e8b5c4f1a90` | `demo`（管理者）。dev と prod の両方に入る（`db/demo`）。同じアドレスの利用者がすでにいれば、その利用者が管理者になる |

#### 招待

管理者が管理画面の「招待」で、メールアドレスとロールを指定してリンクを作り、相手に渡す。**メールは送らない。**
相手はリンク（`/invitations/{token}`）を開き、ログイン（はじめてならサインアップ）してから「参加する」を押す。
扱いの決まりは[要件定義](requirements.md#招待フローphase-3)にある。

- **受け入れるには、ログインした人の確認済みのメールアドレスが、招待したアドレスと一致しなければならない。** リンクを持っているだけでは入れない
- **リンクは作った直後にしか表示できない。** DB にはトークンのハッシュしか持たない。なくしたら、同じアドレスへ招待し直す
- 受け入れの API（`/api/me/invitations/{token}`）はテナントの外にある。受け入れる人は、まだ所属していないため。
  範囲はトークンと本人のメールアドレスで絞り、境界の検証は `InvitationApiTest` が担う
- 別のアドレスで開いた人には、招待先のテナントも、招待したアドレスも返さない

#### フロントエンド

トークンは web のサーバーが受け取り、暗号化して `HttpOnly` の Cookie に置く（`src/lib/auth/session.ts`）。**ブラウザの JavaScript からは読めない。**
`Authorization` を付けるのは Next.js の proxy（`src/proxy.ts`）だけで、期限が近ければリフレッシュトークンで更新する。
画面のコードは認証を意識せずに API を呼ぶ。

- ログインの始まり（`/auth/login`）で、`state` と PKCE の verifier を暗号化した Cookie に置き、コールバックで照合する
- ログアウト（`/auth/logout`）は POST だけを受ける。リフレッシュトークンを失効させ、Cognito のセッションも終える
- **状態を変える要求（POST・PUT・PATCH・DELETE）は、アプリのオリジンから来たものだけを通す**（DEV-124。`isSameOriginRequest`）。
  proxy が `Origin` を、利用者から見たオリジン（`appOrigin`）と比べ、違えば 403 を返す。`Origin` が無ければ `Sec-Fetch-Site` で決める。
  Cookie の `SameSite=Lax` だけでは、同じドメインの別のサブドメインからの要求に Cookie が付く。どちらも無い要求はブラウザからではないとして通す（スモークテスト）
- ログインのセッションが無い要求は、`Authorization` をそのまま渡す。スモークテストのように、トークンを自分で取る呼び出し元のため
- **「デモとして入る」（`POST /auth/demo`）は、web のサーバーが共有のデモのアカウントのパスワードで Cognito にログインする**（[ADR-0029](adr/0029-let-visitors-sign-in-as-shared-demo-account-without-login-screen.md)。`lib/auth/demo.ts`）
  - 取ったトークンはサーバーのメモリに持ち、押した人みんなに配る。残りが 15 分を切ったら取り直す。連打されても Cognito のログインの回数の上限（120 件/秒、アカウントで共有）を使わない
  - セッションには共有の印を付け、ログアウトでリフレッシュトークンを失効させない。失効させると、同じトークンを持つほかの人のセッションも延ばせなくなる
  - パスワードは環境変数 `AUTH_DEMO_USER_EMAIL` と `AUTH_DEMO_USER_PASSWORD` で渡す。dev は Terraform（`modules/web`）、ローカルは `.env`。無ければ `/auth/demo` は 404 で、入口も出さない
  - **入口を表示した時点で、止まっている DB を起こし始める**（DEV-195。`POST /auth/demo/warm`、`lib/auth/demo-warm-up.ts`）。web のサーバーが、API の起こす口（`POST /api/warm-up`）を 1 回呼ぶ。
    quiz-service が `SELECT 1` を流し、Aurora の復帰が始まる。押す前に読んでいる間に復帰が進み、押したあとの待ちが短くなる
    - dev で、止まっている Aurora に対して測った（タスクは動いている）。押してからカテゴリが出るまで、すぐに押すと 24.4 秒、入口を 15 秒読んでから押すと 9.4 秒。DB が起きているときは 7 秒ほど
    - 押した時点で起こしても、ほとんど縮まない。押した直後に、トップが `/api/me/tenants` を呼ぶため
    - 呼ぶのは、サーバー（実行環境）ごとに 1 分に 1 回まで。入口を開いた人の数だけ API を呼ばない
    - 押さずに帰った人の分も、Aurora が起きる。1 回で 15 分ほど（0.5 ACU で約 0.02 ドル）。スクリプトを動かすクローラーでも起きる
    - **起こすのは 1 日（JST）20 回まで**（DEV-217。quiz-service の `DatabaseWarmUp`、`app.warm-up`）。上限まで起こしても 1 日 0.4 ドルほど。
      超えたら DB に触れずに 204 を返し、デモに入るときの要求で起きる（20 秒ほど待つ）
      - 回数はタスクのメモリで数える。prod のタスクは 1 つなので、ほぼ全体の上限になる。web のサーバーは実行環境ごとに分かれて入れ替わるため、web では数えない
      - DB を使ってから 10 分の間は、起きているとみなし、起こさず数えない（一時停止まで prod 15 分、dev 30 分）
      - トークンを付けない。`/api` 配下で認証を求めない唯一の API（`ApiAccessConfigurer`）。認証すると利用者を DB から引くため、上限を確かめる前に起きてしまう。
        誰でも呼べるが、上限があるので、起こされる回数は変わらない。上限を使い切られたら、その日は先に起こさないだけ
      - 起こしても、拾い直し（`DatabaseActivity`）は動かさない
    - タスクが止まっている dev では、API Gateway が 500 か 503 を返して何も起きない。タスクは起こさない
- ログインが要る画面（`/t/...`、`/invitations/...`）を未ログインで開くと、proxy が**開こうとしたパスとクエリ**を戻り先にしてログインへ移す。
  レイアウトは開いているパスを知らないため、そこで戻り先を決めると、テナントのトップにしか戻せない

`/` は、ログインしていなければアプリの説明と 2 つの入口（「デモとして入る」と、アカウントを作ってテナントの作成へ向かう「管理を試す」）を出す（DEV-193。`components/landing/landing.tsx`）。
画面の例の画像は README と同じもので、撮影のスクリプトが `apps/web/src/assets/screenshots/` にも写す（[README の画面](#readme-の画面)）。
リンクを共有したときのカード（OGP、Twitter）とアイコンは、ルートのレイアウトの metadata と `src/app/` の画像で出す（DEV-194）。共有した結果のほかは**すべての画面で同じもの**を出し、ログインが要る画面を貼られても、取りに来た側はログインの画面へ移されて中身は出ない。
カードの画像は絶対 URL が要るため、`metadataBase` を要求のヘッダから決める（`originOf`。ログインの戻り先と同じ決め方）。画像は `pnpm --filter e2e web-images` で、README の画面の画像と `icon.svg` から作る。

**共有した結果（`/share/<トークン>`）だけは、画面ごとのカードを出す**（DEV-207）。結果画面の「結果を共有する」で、web のサーバー（`app/share/route.ts`）がリンクを作る。

- 中身（範囲の名前、正解数、問題数）は、暗号化してリンクのトークンに入れる（`lib/share/token.ts`）。サーバーは何も保存せず、期限も付けない。
  鍵はセッションと同じ秘密から別の用途として導くので、`AUTH_SESSION_SECRET` を入れ替えると、それまでの共有のリンクは読めなくなる
- **点数は、ログインしている利用者のトークンで完了 API から取る。** 画面から送られた点数は使わない。
  proxy のほかにトークンを付けてバックエンドを呼ぶ、数少ない場所になる（ほかはデモの DB を起こす `lib/auth/demo-warm-up.ts`）。期限が切れていれば呼ばずに 401 を返し、画面の読み込み直し（proxy の更新）に任せる
- `/share/<トークン>` はログインなしで開ける。利用者とテナントは出さず、検索にも載せない（`noindex`）
- カードの画像は `ImageResponse` で描く（`lib/share/card-image.tsx`）。日本語のフォントは、描く文字だけを Google Fonts から取る（`lib/share/font.ts`）。取れなければ、数字と英字だけのカードにする
- 結果画面では、同じカードの画像を画像のまま共有・保存できる（`components/play/share-result.tsx`）。
  共有のシートとダウンロードは押した直後にしか使えないブラウザ（Safari）があるため、画像はリンクを作ったら先に取っておく。
  ファイルを共有できるブラウザ（`navigator.canShare`）でだけ「画像で共有」を出す
- モバイルの結果画面からも共有できる（DEV-212）。リンクは同じく web のサーバーが作り、アプリは OS の共有のシートで渡す。
  アプリは web のセッションを持たないため、`POST /share` は `Authorization: Bearer` のトークンも受け付ける。
  ほかのサイトの画面は利用者のトークンを知らず、このヘッダを付けて送らせることもできない（CORS を開けていない）
ログインしていれば、所属テナントの数で出し分ける（0 件: 招待を受けていない旨と、公開テナントの一覧（`/tenants`）への案内 / 1 件: そのテナントへ / 2 件以上: 選択画面）。
所属の一覧はブラウザから取る。サーバーで取ると、proxy 以外でもトークンを付けることになる。

**管理画面は、入口で管理者かどうかを見る**（`components/admin/admin-guard.tsx`）。管理者でなければ中身を描かず、案内を 1 つ出す。
見学者（[ADR-0035](adr/0035-let-shared-demo-account-view-admin-screens-read-only.md)）には中身を描き、上に「見学中です」と出す。保存や削除は押せ、バックエンドが 403 で断り、その理由が画面に出る。
変更のボタンを見学者だけ押せなくすることはしない。管理画面の部品すべてに手が入り、画面を足すたびに同じ配慮が要る。
見学者に見せない画面（招待の一覧）は、`useViewing()` を見て API を呼ばずに理由を出す
所属していないテナントは、存在しないテナントと同じ表示にする。
**これは表示の都合で、権限の判定ではない。** 判定はバックエンドがパスで行い、画面を通さずに API を呼んでも 403 になる。
入口で止めないと、一般ユーザーが URL を直接開いたとき、画面の中の API がそれぞれ 403 を返してエラーが並ぶ。

**利用者が替わると、TanStack Query のキャッシュを作り直す**（ルートレイアウトで `Providers` に利用者をキーとして渡す）。
残すと、前の利用者の応答が次の利用者の画面に出る。

### インフラ（Terraform）

AWS のリソースは Terraform で作る。コンソールで直接変えない。
state の置き場所と環境の分け方は [ADR-0011](adr/0011-terraform-state-and-environments.md) を参照。

| ディレクトリ | 内容 | state のキー |
| --- | --- | --- |
| `infra/terraform/bootstrap` | tfstate のバケット | `bootstrap/terraform.tfstate` |
| `infra/terraform/account` | アカウントに 1 つだけ置くもの（予算、コスト配分タグ、GitHub Actions の OIDC プロバイダ） | `account/terraform.tfstate` |
| `infra/terraform/envs/dev` | dev 環境 | `dev/terraform.tfstate` |
| `infra/terraform/envs/prod` | prod 環境 | `prod/terraform.tfstate` |
| `infra/terraform/modules` | 環境で共有する部品 | — |

```bash
aws sso login --profile quiz-app-admin
export AWS_PROFILE=quiz-app-admin

cd infra/terraform/envs/dev
terraform init
terraform plan
terraform apply
```

**apply はローカルから行う。** CI は整形と `validate` だけで、Terraform からは AWS に触れない。
デプロイに使うロールにも、Terraform を動かす権限は与えていない（[ADR-0015](adr/0015-deploy-by-registering-task-definitions-from-ci.md)）。

- **最新の develop から apply する。** 古いブランチや worktree から流すと、先に apply された別の変更を、その形に戻してしまう。
  PR のブランチから流すときも、develop が先に進んでいたら取り込んでから流す
- **Terraform の変更（権限、環境変数）を含む PR は、マージより前に apply する。** 先にマージすると、デプロイが新しい形を前提に動いて止まる
- 同時に操作すると、あとから始めたほうがロックで止まる（`Error acquiring the state lock`）。
  ロックは S3 上の `*.tflock` で、異常終了で残ったときは `terraform force-unlock <ID>` で外す
- **apply の途中で SSO の認証が切れると、state を S3 に書けない。** 作ったリソースは手元の `errored.tfstate` にだけ記録され、ロックも残る。
  `terraform force-unlock <ID>` のあと `terraform state push errored.tfstate` で戻す。
  認証の有効期限は既定で 1 時間のため、長くかかる apply の前に `aws sso login` し直す
- `-target` は、指定したリソースの依存もたどって巻き込む。ほかに保留中の変更があると、その一部だけが流れて途中で止まることがある。
  plan が意図したリソースだけであることを確かめてから承認する
- provider のバージョンは `.terraform.lock.hcl` で固定している。上げるときは
  `terraform init -upgrade` のあと、`terraform providers lock -platform=darwin_arm64 -platform=linux_amd64`
  で CI（Linux）の分も記録する
- 全リソースに `Project` / `Env` / `ManagedBy` のタグが付く（`default_tags`）

#### Aurora

`modules/database` で作る。ローカルと同じく、スキーマの所有者とアプリの接続先を分ける。
**アプリとマイグレーションはパスワードを持たず、IAM 認証で接続する**（[ADR-0014](adr/0014-connect-to-aurora-with-iam-auth.md)）。

| ロール | 使う者 | 認証 |
| --- | --- | --- |
| `quiz_admin`（マスター） | ロールの作成だけ | パスワード。RDS が作り、Secrets Manager で管理する |
| `quiz` | マイグレーションの単発タスク | IAM 認証 |
| `quiz_app` | quiz-service | IAM 認証 |

`quiz` と `quiz_app` は、apply のときに `sql/bootstrap_roles.sql` を Data API で流して作る。
**apply する環境に AWS CLI が要る。**

Aurora はプライベートサブネットにあり、手元からは直接届かない。SQL を流すときも Data API を使う。
マスターとして流れるため、**RLS は効かない。** 確認のための読み取りにとどめる。

```bash
cd infra/terraform/envs/dev
aws rds-data execute-statement \
  --resource-arn "$(terraform output -raw database_cluster_arn)" \
  --secret-arn "$(terraform output -raw database_master_user_secret_arn)" \
  --database quiz \
  --sql "SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname LIKE 'quiz%'"
```

一時停止している間は `DatabaseResumingException` が返る。十数秒おいてやり直す。

**バックアップは、自動バックアップ（dev は保持 1 日）だけを使う。** 保持の間の任意の時刻に戻せる（PITR）。
戻すときは、元のクラスタを書き換えず、戻した中身で別のクラスタ（`database_restore`）を作り、アプリをつなぎ替える。
手順と、dev で測った時間（使えるまで約 13 分、アプリが戻したデータで動くまで約 25 分）は、[Runbook](runbook.md#aurora-のデータを戻す)にある。

- **戻したクラスタは、内部の ID（`cluster_resource_id`）が変わる。** IAM 認証の許可（`rds-db:connect`）はこの ID に結び付くため、アプリをつなぐには許可も替える。`database_restore` の `use_for_app` がまとめて替える
- PITR で戻すと、Terraform の provider は Data API を有効にしない。モジュールが、戻したときだけ AWS CLI で有効にしてからロールを作る
- ロール（`quiz` / `quiz_app`）は中身と一緒に戻る。ロールの作成は、何度流しても同じ結果になる

#### ドメイン

Route 53 に登録済みのドメインを使う。**ドメイン名は Terraform のコードに書かず、`terraform.tfvars` の `domain_name` に置く**
（Git の管理外。書き方は `terraform.tfvars.example`）。
README のデモの URL（prod の web）だけは、見に来た人が開くために書いている。ドメインを替えたら、README も直す。

| 環境 | web | API | 解説図 |
| --- | --- | --- | --- |
| dev | `dev.<ドメイン>`（Amplify） | `api.dev.<ドメイン>` | `figures.dev.<ドメイン>`（CloudFront） |

ホストゾーンはドメインの登録時に作られ、環境をまたいで使う。Terraform では作らず、参照してレコードを足すだけにする。
ドメインの apex（`<ドメイン>`）には、このアプリ以外の既存のレコードがある。触らない。

#### 認証（Cognito）

`modules/auth` で作る（[ADR-0016](adr/0016-authenticate-with-cognito-managed-login.md)）。

- User Pool は Essentials。サインインはパスワードとパスキーで、画面は Managed Login（Cognito のプレフィックスドメイン）
- パスキーは、一度パスワードでサインインしてから登録する。サインアップの直後は、Managed Login が登録を勧める
- 誰でもサインアップできる。所属とロールはアプリの DB にあり、所属がなければどのテナントのデータにも触れられない
- メールは Cognito の既定の設定（1 日 50 通まで）。確認コードとパスワードの再設定にだけ使う
- コールバックを許すのは `dev.<ドメイン>` と `http://localhost:3000` だけ。**Amplify の既定のドメインからはログインできない**
- web のクライアントのシークレットと、Cookie の暗号鍵は、Amplify の環境変数（`AUTH_*`）に入る
- web のクライアントのスコープは `openid email aws.cognito.signin.user.admin`。最後のものは、バックエンドが確認済みのメールアドレスを取る（`GetUser`）ために要る。
  このスコープのトークンは自分の属性を書き換えられるが、トークンはブラウザに渡らない
- スモークテストの利用者（`smoke@example.com`）も Terraform が作る。パスワードは `terraform output -raw smoke_user_password`
- 見に来た人が試すための、共有のデモのアカウント（`demo@example.com`）も同じ。**パスワードは公開する前提**で、`terraform output -raw demo_user_password`。web にも渡し、「デモとして入る」で使う（[フロントエンド](#フロントエンド)）。
  README に載せている。パスワードを作り直したら、README も直す。
  `example.com` は誰も受け取れないので、パスワードを忘れた人の手続き（確認コード）で乗っ取られることはない
- **モバイルアプリ（`apps/mobile`）のクライアントは、web とは別に置く**（[ADR-0032](adr/0032-build-mobile-app-with-expo-and-sign-in-through-system-browser.md)）。シークレットを持たず、PKCE でコードを受ける。
  戻り先はアプリのスキーム（`quizapp://`）と、Expo Go をシミュレータで動かすときの `exp://127.0.0.1:8081/--/`（`envs/dev` の `mobile_app_url_prefixes`）。空なら作らない。
  prod は `quizapp://` だけ（DEV-208）。自分の端末に入れたビルドから、dev と切り替えてつなぐ
  - クライアントの ID は `terraform output -raw auth_mobile_client_id`。アプリのビルドに渡す。バックエンドには、タスク定義の環境変数 `AUTH_MOBILE_CLIENT_ID` で渡る
  - Managed Login でパスキーを選ばせるため、`ALLOW_USER_AUTH` を許している。シークレットがないので、API からもパスワードの認証を呼べる。できることは Managed Login と変わらない
  - トークンは端末に置かれ、利用者がスコープ `aws.cognito.signin.user.admin` で自分の属性を書き換えられる。メールアドレスは確認するまで替わらず、バックエンドは確認済みのものしか使わない
- E2E テストの利用者（`e2e-*@example.com` の 4 人）も同じ。パスワードは全員で共通で、`terraform output -raw e2e_user_password`（[E2E テスト](#e2e-テスト)）

Managed Login の画面は、web をつながなくても開ける。ログインのあとは `redirect_uri` に戻る（開いていなければエラーの画面になるが、ログインはできている）。

```bash
cd infra/terraform/envs/dev
echo "$(terraform output -raw auth_managed_login_url)/login?client_id=$(terraform output -raw auth_client_id)&response_type=code&scope=openid+email&redirect_uri=http%3A%2F%2Flocalhost%3A3000%2Fauth%2Fcallback"
```

#### Amplify（web）

`modules/web` で作る。ビルドの手順はリポジトリのルートの `amplify.yml` にある（[ADR-0012](adr/0012-serve-frontend-on-amplify-hosting.md)）。

```
ブラウザ → Amplify（dev.<ドメイン>）→ SSR の proxy（アクセストークンを付ける）→ API Gateway → quiz-service
```

- **画面にベーシック認証はかけない。** データはログインとテナントの所属で守られる（[ADR-0016](adr/0016-authenticate-with-cognito-managed-login.md)）。
  スタブ認証の間は、誰にでもなりすませるためかけていた
- SSR の実行時には Amplify の環境変数が渡らない。`amplify.yml` がビルドの中で、サーバー側で読む値（`API_ORIGIN`、`AUTH_*`、`CSP_*`）だけを `.env.production` に書き出す。
  `NEXT_PUBLIC_` を付けないので、ブラウザ向けのコードには入らない
- pnpm は、ビルドの中でだけ `nodeLinker: hoisted` にする。既定の配置では Amplify が `next` を見つけられない
- SSR の実行時に読む値には、画面の CSP で許す送り先（`CSP_IMG_SRC`、`CSP_CONNECT_SRC`）もある。Terraform が解説図の CDN と S3 から入れる（[画面のセキュリティのヘッダ](#画面のセキュリティのヘッダ)）
- **SSR のログは、CloudWatch Logs の `/aws/amplify/<アプリの ID>` に出る**（14 日）。ロググループは Terraform が作る（`modules/web`）。
  Amplify はストリームを作るだけで、グループが無いと書けずに捨てる。グループの名前は `terraform output -raw web_ssr_log_group_name`
- **push でビルドしない。** デプロイのワークフローが、quiz-service の後に起動する（[デプロイ](#デプロイ)）。ビルドは約 3 分。
  手で起動するときは次のコマンドを使う

```bash
cd infra/terraform/envs/dev
aws amplify start-job --app-id "$(terraform output -raw web_amplify_app_id)" \
  --branch-name develop --job-type RELEASE
```

#### 画面のセキュリティのヘッダ

web はすべての応答にセキュリティのヘッダを付ける（DEV-123）。

| ヘッダ | 付けるところ | 強制か |
| --- | --- | --- |
| `Strict-Transport-Security`、`X-Content-Type-Options`、`Referrer-Policy`、`X-Frame-Options`、`Permissions-Policy` | `next.config.ts` | 強制 |
| CSP のうち、ほかのサイトへの埋め込み・`<base>`・`<object>` の禁止 | `next.config.ts` | 強制 |
| CSP の本体（スクリプトは nonce を付けたものだけ、画像と接続の送り先） | proxy（`lib/content-security-policy.ts`） | 強制（DEV-127） |

- **スクリプトは、要求ごとの nonce で許す。** proxy が nonce を作って CSP を要求と応答の両方に載せ、Next.js は要求の CSP から nonce を読んで自分のスクリプトに付ける。
  そのため、画面はすべて要求ごとに描く（静的に書き出すと nonce が付かない）
- 環境ごとに違う送り先（解説図の CDN、S3 への直接のアップロード）は、環境変数 `CSP_IMG_SRC` と `CSP_CONNECT_SRC` で受ける。dev は Terraform（`modules/web`）、ローカルは docker compose と `.env.example`
- **違反したものは、黙って止まる。** 画像は出ず、アップロードは通信エラーになる。違反は `/csp-report` に届き、SSR のログ（[Amplify](#amplifyweb)）に「CSP の違反」として 1 行で出る（URL はパスまで、招待のトークンは伏せる）
- **CI の `e2e` は、E2E のあとに web のログに違反があれば落ちる。** テストが表示を確かめていない所でも気づける。draw.io の編集画面は E2E で開かないため、そこを変えたときは手で確かめる
- 外部の画面を足すとき（埋め込み、外部の API、画像の配信元）は、`lib/content-security-policy.ts` に送り先を足す
- **`eval` は許さない。** Zod は検証を速くするために `new Function` を使えるか試し、どの画面でも違反が報告される。`jitless` で止めている（`lib/zod-config.ts`）

Cookie の暗号鍵を入れ替えるときは `terraform apply -replace=module.web.random_password.session` のあと、ビルドし直す。ログイン中の全員がログアウトされる。

**GitHub のトークンは、アプリを作るときにだけ渡す。** 接続に `admin:repo_hook` の権限が 1 回だけ要る。
ファイルには書かず、環境変数で渡し、作成後はすぐに失効させる。state には残るが、失効していれば使えない。

```bash
TF_VAR_github_access_token=<トークン> terraform apply
```

#### ECS（quiz-service）

`modules/quiz-service` で作る。入口は API Gateway の HTTP API で、ロードバランサーは置かない（[ADR-0019](adr/0019-expose-api-through-api-gateway-http-api.md)）。

```
インターネット → API Gateway（HTTPS、api.dev.<ドメイン>）→ VPC リンク → quiz-service（Fargate Spot / arm64 / 0.25 vCPU・1 GB）→ Aurora（IAM 認証）
```

- API Gateway は、ECS が Cloud Map に登録したタスクを引き、VPC リンクから直接送る。ポートまで引けるように SRV レコードで登録している
- **入口では認証しない。** アクセストークンはアプリが検証する（[認証](#認証)）。トークンを持たない要求もタスクまで届き、アプリが DB に触れずに 401 を返す。
  以前は ALB が秘密のヘッダ（`X-Origin-Verify`）で web の proxy からの要求だけを通していたが、やめた。proxy はセッションの無い要求の `Authorization` をそのまま中継するため、ヘッダで守れるものがなかった
- 通すのは `/api/{proxy+}` だけ。アクチュエータなどは API Gateway が 404 を返す。既定のエンドポイント（`*.execute-api.amazonaws.com`）は閉じている
- **送り先の待ち時間は最大 30 秒**（HTTP API の上限）。超えると 504 が返り、画面が再試行する。止まっている Aurora の復帰は、たいてい 20 秒ほどで済む
- スロットリングは 20 件/秒、バースト 60。超えると 429 が返る。叩かれ続けたときの費用に上限を付けている
- **API 全体の上限とは別に、quiz-service が利用者ごとに上限を掛ける**（DEV-125。`ratelimit/`）。全体の上限だけでは、1 人が使い切ると全員が 429 になる
  - 利用者ごとに 5 件/秒、バースト 30。重い操作（`@HeavyOperation`。画像と PDF の取り込みの完了、draw.io の図の作成、クイズの取り込み、招待の作成・確認・受け入れ、テナントの作成）は、さらに 1 分に 20 件
  - 超えると 429 と `Retry-After`（秒）を返す。形はほかのエラーと同じ RFC 9457。画面は 4xx を再試行しない
  - **IP ではなく、アクセストークンから特定した利用者で数える。** 画面からの要求は web の proxy（Amplify）を通るため、API Gateway から見た送り元の IP は利用者を表さない。
    HTTP API には WAF も付けられない
  - 認証の後、テナントの所属を確かめる前に数える。超えた要求で、所属を DB に問い合わせない。アクセストークンのない要求（401）は数えず、全体の上限で受ける
  - 数えるのはタスクのメモリ。デプロイの入れ替えの間はタスクが 2 つになり、上限も 2 倍になる。タスクを増やすときは、共有の置き場所（DynamoDB など）に替える
  - テストと、docker compose の一式（E2E を流す）では止めている（`app.rate-limit.enabled`）。どちらも同じ利用者で要求を続けて送り、上限に当たる。上限そのものは `RateLimitApiTest` が、上限を小さくして確かめる
- TLS は 1.2 / 1.3（HTTP API で選べるのは `TLS_1_2` のポリシーだけ）。証明書は ACM が DNS 検証で自動更新する
- アクセスログは CloudWatch Logs の `/aws/apigateway/quiz-app-dev`。**パスは残さない。** 招待を受け入れる API のパスにはトークンが入る
- **タスクの状態は、コンテナのヘルスチェック（中から `curl` でアクチュエータを叩く）で決まる。** 通るまで Cloud Map で UNHEALTHY のままで、API Gateway は要求を送らない。
  デプロイの入れ替えとサーキットブレーカーも、この結果で判断する
- アクセストークンの発行者と web のクライアントは、タスク定義の環境変数（`AUTH_ISSUER`、`AUTH_CLIENT_ID`）で渡す。マイグレーションのタスクにも渡す。無いと起動しない
- アプリは起動時に DB へつながない（`spring.data.jdbc.dialect`）。マイグレーションのタスクは `quiz_app` に接続できず、
  アプリも起動のたびに一時停止中の Aurora を起こさずに済む
- タスクはパブリックサブネットに置き、パブリック IP から ECR や CloudWatch Logs へ出る（[ADR-0013](adr/0013-run-ecs-tasks-in-public-subnets.md)）。
  受信は API Gateway の VPC リンクからだけ
- DB へは AWS Advanced JDBC Wrapper の `iam` プラグインで接続する。接続先の URL が `jdbc:aws-wrapper:postgresql:` のときだけ使われ、
  ローカルは素の PostgreSQL ドライバのまま。違いはタスク定義の環境変数だけにある
- ログは CloudWatch Logs の `/ecs/quiz-app-dev/quiz-service`（`app/` と `migrate/`）。JSON で出し、14 日で消える（[ログ](#ログquiz-service)）
- タスクには、分散トレースのコレクタ（`otel-collector`、メモリ 128 MB まで）も入る（[分散トレース](#分散トレース)）
- 起動に失敗したら、前のタスク定義に自動で戻る（デプロイサーキットブレーカー）
- **dev のサービスは Fargate Spot で動かす**（DEV-182。`fargate_spot`）。prod は Fargate のまま
  - AWS が容量を取り戻すときは、2 分前に知らせてタスクを止める（`stopCode` は `SpotInterruption`）。サービスが新しいタスクを Spot で起こし、使えるまで API は止まる。
    タスクの停止のアラームは鳴らない（[アラーム](#アラーム)）
  - Spot の容量が取れなければ、取れるまで起こせない。Fargate へは逃がさない。続くようなら、サービスの `capacity_provider_strategy` を `FARGATE` に替える（クラスタには両方を結び付けてある）
  - **マイグレーションの単発タスクは Fargate で流す**（`deploy-quiz-service.sh` の `--launch-type FARGATE`）。途中で止められると、どこまで流れたかが分からなくなる
  - Fargate と Spot を切り替える apply は、サービスの新しいデプロイを伴う（`force_new_deployment`）。動いているタスク定義のまま入れ替わる
- **使われなくなったら止める**（DEV-153。`idle_stop.tf`）。API への要求が 30 分ないと、CloudWatch のアラーム（`quiz-app-dev-quiz-service-idle`）が ALARM になり、
  EventBridge から Step Functions がタスクの数を 0 にする。入れ替えの途中（デプロイ）なら止めない。朝に戻すことはせず、使うときに起こす。
  **起動してから 30 分たっていないタスクは、すぐには止めない。** 残りの時間だけ待ち、アラームがまだ ALARM なら止める。
  アラームは最後の要求から数えるため、最後の要求から間もないうちに起こすと（深夜の停止の直後など）、起こしてすぐに止まってしまう（DEV-153 で起きた）。
  深夜 2:00（日本時間）にも止める（`schedule.tf`）。起こしたまま一度も使わないと、アラームの状態が変わらず止まらないため、その拾い直し。
  止まっている間、API は API Gateway が 500 か 503 を返し（送り先のタスクがない。どちらになるかは選べない）、画面には「サーバーが止まっているか、起動の途中です」と出る。
  画面は、ProblemDetail でない 500 / 503 をこれとみなす（DEV-148）。そのため、**アプリのエラーは、想定していない例外や無いパスも含めて、すべて ProblemDetail で返す**（`ProblemErrorController`）
  タスクの数は Terraform では無視している。apply しても起動しない
- 使われていないアラームは、通知につないでいない。ALARM がふつうの状態で、異常ではない。止めたかどうかと理由は、Step Functions のログ（`/aws/vendedlogs/states/quiz-app-dev-quiz-service-idle-stop`）に出る

止まっている間に使うときは、画面の「サーバーを起動する」を押す（DEV-154。`wake.tf`）。止まっているときの案内（`ApiErrorAlert`）の中に出る。
API が使えるまで 1.5〜2 分かかる（DEV-182 で、0.25 vCPU の Spot で 2 回測り、85 秒と 122 秒。Spring の起動が 46 秒と 81 秒で、ばらつく）。使い終わって 30 分たつと、また止まる。

```
画面「サーバーを起動する」→ web の proxy（アクセストークンを付ける）→ API Gateway の POST /api/wake
  → JWT の認可（Cognito。発行者と、web かモバイルアプリのクライアント）
  → Lambda（wake_api。JWT の sub を確かめる）→ Step Functions（StartSyncExecution）→ 止まっていれば ECS の UpdateService（タスク数 1）
                                                                                              と、Aurora に SELECT 1（Data API）を同時に
画面は 10 秒おきに /api/me/tenants を読み、バックエンドに届いたら読み込みをやり直す（5 分で諦める）
```

- タスクが止まっていても届くよう、API Gateway が極小の Lambda（依存なし、Terraform が zip で載せる）経由で Step Functions を起動する。quiz-service を通らない
- **許可したアカウント（`wake_allowed_subs`）だけが起こせる（DEV-229）。** API Gateway HTTP API の統合パラメータでは JWT の `sub` を Step Functions へ直接組み立てて渡せないため、間に挟んだ Lambda が `sub` を許可一覧（`envs/dev` の `terraform.tfvars` で渡すものと、スモークテストの利用者）と照合し、含まれなければ起こさずに `403` を返す。画面は待たずに「起動できませんでした」と出す（デモのアカウントや他のアカウントでは起こせない）
- 何度押されても、タスクは 1 つより増えない。流量の上限はほかの API より低い（1 件/秒、バースト 5）
- **押したあとは、5 分の間ボタンを出さず、起動中を出す**（DEV-211。`lib/wake.ts`）。頼んだ時刻をブラウザ（`localStorage`）に覚え、読み込み直したときと別のタブでは、起こさずに続きを待つ。同じ画面に並んだ案内も、起動中を共有する。
  別の端末や別の人が起こしたことは分からないが、そこで押しても害はない（サーバーに起動中かを問い合わせる口は足さない）
- 起こす口は dev にだけある。ローカルと prod でボタンを押すと、「起動できませんでした」と出る
- 電話から起こすとき（DEV-152）も、同じステートマシンを呼ぶ
- モバイルアプリ（`apps/mobile`）からも起こせる（DEV-209）。アプリは API Gateway を直接呼ぶため、JWT の認可はアプリのクライアントのトークンも受け付ける
- **Aurora も一緒に起こす**（DEV-181）。アプリは起動のときに DB へつながないため、起こさないと、タスクが使えるようになってからの最初の要求で、Aurora の復帰（15〜20 秒）を待つ。
  タスクの起動を待つ間に、復帰が済む
  - Data API はマスターのシークレットで接続する。ロールが送れる先は dev のクラスタだけで、送る SQL（`SELECT 1`）は定義に固定してあり、外から渡せない
  - 一時停止中は `DatabaseResumingException` が返るが、復帰は始まる。ほかの失敗でもタスクは起こし、理由は起こす手順のログに残る
  - デプロイが起こすときは、Aurora を起こさない。マイグレーションがあればそれが起こし、無くてもスモークテストの最初の 1 本が待つだけで、人は待たない

手で起動するときは、次のコマンドを使う。

```bash
aws ecs update-service --cluster quiz-app-dev --service quiz-service --desired-count 1
```

**デプロイは GitHub Actions が行う**（[デプロイ](#デプロイ)）。Terraform が持つのはタスク定義の形（環境変数、ロール、CPU など）までで、
どのイメージを動かすかは持たない。サービスが参照するリビジョンの変化は、Terraform では無視している。

動作を確かめるときは、アクセストークンを付けて呼ぶ。トークンはスモークテストの利用者で取る（[スモークテスト](#スモークテスト)）。

```bash
curl -H "Authorization: Bearer $TOKEN" "$(terraform output -raw quiz_service_url)/api/t/smoke/admin/categories"
```

#### ログ（quiz-service）

AWS では、ログを JSON（ECS 形式）で出す（タスク定義の環境変数 `LOGGING_STRUCTURED_FORMAT_CONSOLE=ecs`）。
Logs Insights が項目を読み取り、要求の ID やテナントで絞り込める。例外のスタックトレースも 1 件のログに収まる（平文では行ごとに分かれる）。
**ローカルは平文のまま。** 手元で JSON を見たいときは、同じ環境変数を付けて起動する。

各行に、要求の文脈が載る（`logging/LogContext.kt`）。

| 項目 | 中身 |
| --- | --- |
| `http.request.id` | 要求の ID。API Gateway の要求の ID を引き継ぐ（アクセスログの `requestId` と同じ値）。応答の `X-Request-Id` にも返る |
| `tenant.id` | パスのテナント |
| `user.id` | アプリの利用者の ID（`core.users.id`） |
| `trace.id`、`span.id` | トレースの ID と区間の ID（[分散トレース](#分散トレース)）。入れ子ではなく、名前に `.` を含む 1 つの項目。Logs Insights では `` `trace.id` `` と書く |

**載せるのは ID だけ。** メールアドレス、トークン、Webhook の URL は、文脈にもメッセージにも出さない（`RequestLogApiTest`、`SlackWebhookApiTest`）。

`/api` の要求は、終わりに 1 行を出す（`RequestLogFilter`）。メソッド、ルートの型（`http.route`）、ステータス（`http.response.status_code`）、
かかった時間（`http.duration_ms`）を持つ。**パスではなくルートの型を出す。** 招待を受け入れる API のパスにはトークンが入る。
ヘルスチェックは出さない。

Outbox を送るスレッドにも、要求の ID とテナントを引き継ぐ。拾い直し（`OutboxRelay`）は要求と関係なく動くため、載らない。

Logs Insights では、ロググループ `/ecs/quiz-app-dev/quiz-service` を選んで流す。

```
# 1 つの要求を追う（画面に出たエラーの X-Request-Id、アクセスログの requestId から）
fields @timestamp, log.level, message, error.type
| filter http.request.id = "<要求の ID>"
| sort @timestamp asc

# 5xx の多いテナント
filter http.response.status_code >= 500
| stats count(*) as errors by tenant.id
| sort errors desc

# 遅い API。ルートの型ごとに数える
filter ispresent(http.duration_ms)
| stats count(*) as requests, avg(http.duration_ms) as avg_ms, pct(http.duration_ms, 95) as p95_ms, max(http.duration_ms) as max_ms
  by http.request.method, http.route
| sort p95_ms desc

# 警告と例外
fields @timestamp, log.level, message, error.type, tenant.id, http.request.id
| filter log.level in ["WARN", "ERROR"]
| sort @timestamp desc
```

#### 分散トレース

1 回の操作を、web の proxy から quiz-service、DB、イベント、通知（Lambda）まで、1 本のトレースで追う（DEV-110。[ADR-0026](adr/0026-trace-requests-with-micrometer-and-x-ray.md)）。送り先は X-Ray。

```
web の proxy（traceparent を作る）→ API Gateway → quiz-service（HTTP、DB の接続と問い合わせ）→ 同じタスクのコレクタ → X-Ray
quiz-service が Outbox に書く（traceparent も残す）→ PutEvents の TraceHeader → EventBridge → Lambda（アクティブトレース）→ X-Ray
```

- quiz-service は Micrometer Tracing（OpenTelemetry）で取り、同じタスクの ADOT コレクタ（`otel-collector`）へ OTLP で送る。
  送り先は環境変数 `MANAGEMENT_OPENTELEMETRY_TRACING_EXPORT_OTLP_ENDPOINT` で決まり、**ローカルとテストでは送らない**（trace ID は作られ、ログに載る）
- **web の proxy は `traceparent` を毎回作り直す。** ブラウザから届いたものは使わない。web の中の時間はトレースに載らない
- **記録するかは quiz-service が決める**（`trace-id-ratio`、割合は Terraform の `tracing_sampling_probability`。dev はすべて）。呼び出し元の印には従わない。外から記録の量を増やされないようにする
- trace ID の先頭 8 桁は、作った時刻（エポック秒）。X-Ray は、先頭が時刻として読めない trace ID を捨てることがある。web と quiz-service が同じ形で作る
- DB の区間は、接続（プールからの取り出し。止まっている Aurora の復帰を待つ時間を含む）と問い合わせ。SQL の文は載り、値は載らない
- トレースにしないもの: ヘルスチェック、定期的な処理（拾い直し、整合性の確認）と、その中の DB の操作。拾い直しで送ったイベントは、Outbox の行に残した文脈で元の要求につながる
- コレクタは止まってもタスクを止めない（`essential = false`）。トレースが欠けるだけ。コレクタのログは `/ecs/quiz-app-dev/quiz-service` の `otel-collector/`

ログ（JSON）の各行に `trace.id` と `span.id` が載る。要求の ID（`http.request.id`）と並ぶので、行き来できる。

```
# トレースの ID から、その要求のログを引く（ロググループ /ecs/quiz-app-dev/quiz-service）
fields @timestamp, log.level, message, http.request.id
| filter `trace.id` = "<trace ID>"
| sort @timestamp asc
```

トレースは、CloudWatch のコンソールの「トレース」（X-Ray）で、trace ID かサービスの地図から開く。X-Ray は trace ID を `1-<先頭 8 桁>-<残り 24 桁>` の形で表示する。

#### データの整合性

DB の制約では表しきれない決まりを、quiz-service が **1 日に 1 回** 確かめる（DEV-115。`quiz/infrastructure/integrity/`）。
ドメインは保存のたびに守っているが、シード、手で流した SQL、マイグレーションはドメインを通らない。

| 決まり（`integrity.rule`） | 中身 |
| --- | --- |
| `choice-count` | 公開中のクイズの選択肢が 2〜6 個でない。下書きで 7 つ以上ある（DEV-243） |
| `correct-choice-count` | 公開中のクイズに正解がない |
| `explanation-blank` | 公開中のクイズの解説が空白だけ |
| `missing-figure` | 問題文か解説が、同じテナントにない図（`figure:<ID>`）を指している |
| `alive-under-deleted-parent` | 削除済みのカテゴリか難易度の下に、削除されていない難易度やクイズがある |

- 削除済みのクイズは見ない。出題されないため
- Outbox の送り残しは、ここでは見ない。拾い直しが経過時間を出し、アラームが鳴る（[イベント](#イベント)）
- **利用者が DB を使ってから 5 分の間に、前に流してから 1 日たっていれば流す。** Outbox の拾い直しと同じく、Aurora を起こさない（min 0 ACU）。
  決まった時刻に流すと、そのたびに一時停止中の Aurora を起こす。前に流した時刻はタスクごとに持ち、タスクは毎朝起動し直すため、その日の最初の利用で流れる
- 誰も使わない日は流れない。その日はデータも変わらない
- **テナントを 1 つずつ、そのテナントを設定して読む。** テナントをまたいで読む印（Outbox の `app.outbox_relay`）は作らない。行レベルセキュリティの外に出る口を増やさない
- 読むだけ。崩れたものは直さない。直し方は崩れ方による
- 崩れたものは 1 件ずつ WARN でログに出す。**載せるのは ID だけで、問題文や解説は出さない。** 最後に件数（`integrity.violations`）を 1 行出し、1 以上でアラームが鳴る（[アラーム](#アラーム)）
- 確かめられなかったとき（DB の失敗）は、ログに残して次の回（1 分後）にやり直す
- デモのシードも、同じ決まりを満たすことを `DemoSeedTest` が確かめる。dev へ載せる前に気づける

流れたかどうかは、ロググループ `/ecs/quiz-app-dev/quiz-service` を Logs Insights で見る。

```
fields @timestamp, log.level, message, integrity.rule, tenant.id, integrity.subject_id
| filter ispresent(integrity.violations) or ispresent(integrity.rule)
| sort @timestamp desc
```

#### 技術ニュースからの下書き

AI（Bedrock）が AWS の What's New から作ったクイズの下書きを、quiz-service がデモのテナントに取り込む（DEV-161。[ADR-0031](adr/0031-draft-quizzes-from-official-tech-news-with-bedrock.md)。`quiz/infrastructure/newsquiz/`）。
下書きを作って S3 の受け箱（`inbox/`）に置くのは Lambda（`news-quiz-drafter`）で、quiz-service は読むだけ。

- **利用者が DB を使ってから 5 分の間に、前に見てから 1 時間たっていれば受け箱を見る。** Outbox の拾い直しやデータの整合性の確認と同じく、Aurora を起こさない
- 入れる先（テナント、カテゴリ、難易度）は設定（`app.news-quizzes.*`）の名前で指す。カテゴリと難易度はシードが作る
- **下書きとして入れ、元にした発表の URL（`quiz.quizzes.source_url`）を持たせる。** 取り込みの API と同じユースケースを通すので、決まりと問題文の重複もそこで確かめる
- AI の下書きは、そのまま公開できる形（選択肢 4 つ、正解 1 つ、解説あり）で、出典が `https://aws.amazon.com/` の下のものだけを受け付ける。満たさないもの、読めないもの、同じ問題文のものは、ログに残して捨てる
- 確かめていない AI の下書きが 30 件あれば、取り込まずに受け箱に残す
- 受け箱の形は `docs/news-quizzes/draft.json` の見本に固定する。読めることは `NewsQuizDraftSampleTest` が確かめる
- **既定では止めている**（`app.news-quizzes.enabled`）。dev だけで、タスク定義の環境変数（`NEWS_QUIZZES_ENABLED`、`NEWS_QUIZZES_BUCKET`）で動かす

確かめて公開するのは、管理画面のふつうのクイズの編集で行う（DEV-162）。AI の下書きのための画面や API は分けない。

- 管理の一覧は、出典の URL（`sourceUrl`）を返し、作った人で絞り込める（`aiGenerated`）。画面は「AI」の印を付ける
- 編集の画面は、AI が作ったことと、元の発表へのリンクを出す。**出典の URL は、直しても公開しても変わらない。** 更新の要求では受け取らない
- 解く人には、採点の結果と結果の画面で、AI が作って管理者が確かめたことと、元の発表へのリンクを出す（`components/play/parts.tsx` の `AiSourceNote`）。
  解説の最後の出典のリンクは管理者が消せるため、別に出す。出題の時点では返さない

取り込んだかどうかは、ロググループ `/ecs/quiz-app-dev/quiz-service` を Logs Insights で見る。

```
fields @timestamp, message, news_quizzes.imported, news_quizzes.discarded
| filter message like /技術ニュースの下書き/
| sort @timestamp desc
```

#### アラーム

異常は、メールで知らせる（DEV-108）。送り先は環境に 1 つの SNS のトピック（`modules/alarms`）で、アドレスは `terraform.tfvars` の `alarm_email`。
**購読は、届いた確認のメールのリンクを開くまで有効にならない。** トピックを作り直したときも、確かめ直す。

**メールは、件名から日本語にして送る**（DEV-214。`modules/alarms/mailer`）。AWS が送るメールは、件名と本文の枠が英語に固定され、何が起きたか分からない。

```
アラーム・EventBridge のルール・予算 → アラームのトピック → Lambda（日本語にする）→ メールのトピック（購読はここ）→ メール
```

- 件名は「【dev】quiz-service が 5xx を返しました。」のように、どこからか（dev / prod / アカウント）と、何が起きたかを出す。**アラームの説明（`alarm_description`）の最初の文が件名になる。** アラームを足すときは、最初の文を「何が起きたか」にする
- 本文は、日本時間の時刻、説明（見るものと手順）、アラームの画面へのリンク。AWS の判定（英語）は最後に添える
- 予算（`infra/terraform/account`）も、SNS に送ってから日本語にする。実績か予測か、いくらになったかを件名に出す
- EventBridge のルール（タスクの停止）は、送る文の最初の文が件名になる
- 日本語にできなかったときは、元の文のまま送る。知らせを落とさない
- Lambda は Node.js で、依存は Lambda が持つ AWS SDK だけ。**コードは Terraform が zip にして載せる**（quiz-service や通知と違い、デプロイのワークフローを通さない）。テストは CI の `terraform` ジョブが流す（`node --test`）

| アラーム | 鳴る条件 | 鳴ったら見るもの |
| --- | --- | --- |
| `quiz-app-dev-quiz-service-server-errors` | アプリが 5xx を返した（5 分で 1 回でも） | Logs Insights で `http.response.status_code >= 500` の行を探し、`http.request.id` でその要求のログを追う（[ログ](#ログquiz-service)） |
| `quiz-app-dev-quiz-service-gateway-errors` | API Gateway がタスクから応答を得られなかった（502 / 504 が 5 分で 3 回） | アクセスログの `requestId` から、アプリのログの `http.request.id` を引く。タスクが固まっていないか、DB の接続を待っていないか |
| `quiz-app-dev-quiz-service-outbox-stuck` | Outbox に 3 分以上送れていないイベントがある | アプリのログの「イベントを送れませんでした」で理由を見る。送れるようになれば、拾い直しが送る |
| `quiz-app-dev-quiz-service-integrity-violations` | データの整合性が崩れている（1 件でも。[データの整合性](#データの整合性)） | アプリのログの「データの整合性が崩れています」で、決まり（`integrity.rule`）、`tenant.id`、対象の ID（`integrity.subject_id`）を見る |
| `quiz-app-dev-notification-dlq-not-empty` | 通知が DLQ に入った（[通知](#通知notification-service)） | DLQ の中身と、Lambda のログ |
| `quiz-app-dev-news-quiz-drafter-errors` | 技術ニュースから下書きを作る Lambda が失敗した（[技術ニュースの下書き](#技術ニュースの下書きnews-quiz-drafter)） | Lambda のログ。その日は作られない |
| タスクの停止（EventBridge のルール） | quiz-service のタスクが落ちた、起動に失敗した、ヘルスチェックに落ちた | メールの理由と、`/ecs/quiz-app-dev/quiz-service` の止まる前のログ |

数えるものの多くは、アプリが JSON で出すログ（[ログ](#ログquiz-service)）から、メトリクスフィルタで作る（`modules/quiz-service` の `alarms.tf`）。
**ログの項目の名前（`http.response.status_code`、`outbox.oldest_unpublished_seconds`、`integrity.violations`）を変えると、アラームが黙って鳴らなくなる。**

**誤報を出さない。** 使われていないときと夜間の停止、デプロイの入れ替え、止まっている Aurora の復帰は、ふつうに起きる。

- **API Gateway の 5xx の率は使わない。** 止まっている間は、送り先のタスクがなく 500 か 503 が返る。アプリの 5xx と、API Gateway の 502 / 504 を分けて数え、500 と 503 は数えない。昼にタスクがなくなったことは、タスクの停止で分かる
- 止まっている Aurora の復帰が 30 秒を超えると、504 が 1 回出て画面が再試行する。5 分で 3 回からにして、これでは鳴らさない
- タスクの停止は、ECS が自分で止めたもの（デプロイの入れ替え、使われていないときと夜間の停止、dev の Spot の中断）とマイグレーションの単発タスクを除く。絞り込みは、本物の EventBridge で確かめた（`aws events test-event-pattern`）
- データが無い時間（使われていない、夜間）は、異常とみなさない
- Outbox の閾値は、拾い直しが動く時間（利用者が DB を使ってから 5 分）より短くする。長いと、測れないうちに拾い直しが止まる

アラームにしなかったもの。

- **デプロイのサーキットブレーカーが戻した**: デプロイのジョブが失敗し、GitHub から通知が届く。重ねない
- **Aurora の復帰の失敗、長すぎる復帰**: 利用者には 5xx か 504 として表れ、上のアラームで分かる。RDS のイベントは、一時停止と復帰のたびに出て、失敗だけを選べない

回復したとき（OK に戻ったとき）は知らせない。タスクが落ちては起動し直すことを繰り返すと、そのたびにメールが届く。

鳴ったときの手順は、[Runbook](runbook.md) にある。

メールまで届くかは、アラームの状態を手で変えて確かめられる。次の評価で、実際の値に戻る。

```bash
aws cloudwatch set-alarm-state --alarm-name quiz-app-dev-quiz-service-server-errors \
  --state-value ALARM --state-reason "通知の確認"
```

#### ダッシュボード

運用で見るものを、CloudWatch のダッシュボード `quiz-app-dev` の 1 画面にまとめている（DEV-109。`modules/dashboard`）。
**コンソールで直接変えない。** 変えたら、Terraform を書き換えて apply する。

```bash
cd infra/terraform/envs/dev
terraform output -raw dashboard_url
```

上から、要求が流れる順に並べている。

| 段 | 載せているもの |
| --- | --- |
| アラーム | [アラーム](#アラーム)の状態 |
| 要求（API Gateway） | 要求の数、応答の時間（p50 / p95、タスクの p95）、4xx・5xx・アプリの 5xx・502 / 504 |
| quiz-service（ECS） | 動いているタスクの数、CPU とメモリ、遅い API（ルートの型ごとの p95。ログから） |
| Aurora | ACU、接続の数と CPU、Outbox の送れていない最も古いイベント |
| イベントと通知 | EventBridge に送った数と失敗、通知のルール（当てはまった・Lambda に送った・送れなかった）、Lambda の実行とエラー、DLQ |
| ログ | quiz-service の警告と例外（新しい順） |

ふつうに見える形。異常と取り違えない。

- **使われていないときと深夜は、タスクの数が 0 になり、ECS の線が途切れる**（[ECS](#ecsquiz-service)）
- **Aurora の ACU は、使われないと 0 になる**（一時停止）。使い始めの要求は、タスクの p95 が数秒〜20 秒ほどに跳ねる。復帰を待っている
- API Gateway の 5xx には、止まっている間の 500 / 503 が入る。アプリの不具合はアプリの 5xx で見る
- EventBridge に送った数は、バスごとには出ない（アカウントで 1 つ）。いま送るのは quiz-service だけ

載せていないもの。

- トレース（要求が web から quiz-service、イベントまでどう流れたか）は、X-Ray で見る（[分散トレース](#分散トレース)）
- Amplify（web）の SSR の時間とエラーは、Amplify のコンソールで見る。SSR のログは `/aws/amplify/<アプリの ID>` にある

費用はかからない。ダッシュボードは 3 つ（それぞれメトリクス 50 個）まで無料で、これは 1 つ・約 20 個。
ログのウィジェット（Logs Insights）だけは、開くたびに読んだ量（1 GB あたり 0.0076 ドル）がかかる。dev の量ではほぼ 0。

#### 解説図（S3 + CloudFront）

`modules/figures` で作る（[ADR-0017](adr/0017-deliver-figures-with-cloudfront-signed-urls.md)）。

```
管理者 → web の proxy → quiz-service → S3（原本と SVG）と quiz.figures（行）
利用者 → <img src="/api/t/{slug}/play/figures/{id}/preview"> → web の proxy → quiz-service（所属と行を確かめる）
       → 302（署名付き URL、期限 5〜10 分）→ CloudFront（figures.dev.<ドメイン>）→ OAC → S3
```

画像（PNG・JPEG）と PDF は、ブラウザが S3 へ直接上げる（ADR-0020）。大きな本体を、web の proxy にも quiz-service にも通さない。

```
管理者 → quiz-service（上げる URL を出す）→ ブラウザ → S3 の incoming/（検査の前。誰にも配らない）
       → quiz-service（完了を受けて中身で種類を決める。画像は読み直して img/ へ。
                       PDF は 1 ページ目を画像にして img/ へ置き、本体はそのまま pdf/ へ写す）→ quiz.figures（行）
```

- **誰に見せるかは quiz-service が決める。** CloudFront は署名を確かめるだけで、署名のない要求と期限の切れた要求は 403 で返す
- **SVG はアプリのオリジンから返さない。** SVG はスクリプトを含められる。CloudFront が CSP（`sandbox`）と `nosniff` を付けて返す
- **draw.io の SVG は、端末の配色によらず明るい色で描かれるようにして置く**（`SvgDocuments.lightOnly`）。
  draw.io は `color-scheme: light dark` と `light-dark()` で書き出し、ダークモードの端末では図形が黒くつぶれる。図は白い背景に出すため、ルートの `color-scheme` を `light` にする。
  図は書き換えないため、これより前に置いた図は「描き直す」で直る
- キーにテナントを含める（`svg/{テナントの ID}/{図の ID}.svg`、`drawio/...`、`img/...`、`pdf/...`、`incoming/...`）。
  CloudFront が読めるのは `svg/`、`img/`、`pdf/` の下だけ。原本は API を通して管理者にだけ返し、`incoming/` は誰にも配らない
- 種類は、申告ではなく中身の先頭のバイトで決める。大きさの上限も、決まった種類のものを使う
- **画像は、上がってきたものをそのまま配らない。** 中身の先頭のバイトで PNG か JPEG かを確かめ、画像として読み直して置く
  （`quiz/domain/FigureImage.kt`）。位置情報などのメタデータは残らない。写真の向き（EXIF）は、落とす前に画素へ反映する
- 画像は 10 MB・5,000 万画素まで。長い辺は 2,000 px までに縮める。展開する前にヘッダで画素数を確かめ、読むときも間引いて読む
- **PDF は読み直さず、そのまま置く**（20 MB まで）。バケットの中で `incoming/` から `pdf/` へ写し、ブラウザの PDF ビューアで新しいタブに開く。
  配るときの応答ヘッダは図と同じ（CSP の `sandbox` の下でも、Chrome と Safari の PDF ビューアは開く）
- **PDF の 1 ページ目は、画像にして解説の中に出す**（[ADR-0021](adr/0021-render-first-page-of-pdfs-as-images.md)、`quiz/domain/FigurePdf.kt`）。
  完了を受けたとき、quiz-service が PDFBox で描き、長い辺 2,000 px の JPEG にして、同じ図の ID で `img/` に置く。
  本文の中に出す画像は `/play/figures/{id}/preview` が送る（PDF は 1 ページ目の画像、ほかは図そのもの）。開くのにパスワードが要る PDF は受け付けない
- PDF に埋め込まれていない日本語のフォントは、イメージに入れた IPAex ゴシックで代わりに描く（`services/quiz-service/Dockerfile`）。
  テストは日本語の文字を描かないため、手元にこのフォントがなくても通る
- 上げる URL は署名付き PUT で、種類と大きさを署名に含める（期限 5 分）。AWS SDK for Java v2 は、大きさの範囲を条件にできる署名付き POST を作れないため。
  大きさは、完了を受けたときにも確かめる
- バケットの CORS は、画面のオリジン（`dev.<ドメイン>`）からの PUT だけを許す。`incoming/` に残ったものは 1 日で消える
- アプリのロールは、バケットの一覧（ListBucket）も持つ。一覧の権限がないと、S3 は無いオブジェクトを 404 ではなく 403 で返し、
  「まだ上がっていない」と見分けられない
- **図は変えない。** 描き直した図は新しい ID になる。キャッシュを無効にする操作は要らない
- 図は、管理画面の図の一覧か、クイズの編集画面（解説から外して、保存したときに消す。DEV-168）から消す（DEV-165、DEV-166）。**公開中・下書きの問題が解説で使っている図は、消せない**（409）。
  ゴミ箱の問題だけが使っている図は消せ、その問題はゴミ箱から戻せなくなる（`RestoreObstacle.MISSING_FIGURE`）。データの整合性の決まり（`missing-figure`）を、操作で崩さないため
- **消した図は、7 日の間、前の版が残る**（バケットの版。DEV-117）。Aurora をバックアップから戻すと、戻した行が後から消した図を指すことがあるため。
  Aurora の保持（1 日）より長く残す。図は消すとき以外に書き換えないので、増える費用はほとんどない
- 署名の秘密鍵は Terraform が作り、SSM Parameter Store（SecureString）に置く。アプリのタスクに ECS の `secrets` で渡す
- 証明書は CloudFront のため us-east-1 に置く（`aws.us_east_1` の provider）
- ローカルには CloudFront がない。LocalStack の S3 の署名付き URL を返す。応答ヘッダと署名の検証は、dev のスモークテストで確かめる

**図は、解説の本文から ID で指す**（[ADR-0020](adr/0020-reference-figures-from-explanations-and-add-images-and-pdfs.md)）。
`![代替テキスト](figure:<図の ID>)` で本文の中に出し、`[文字](figure:<図の ID>)` で新しいタブに開く。
クイズを保存するとき、指している図がテナントにあるかを quiz-service が確かめる。クイズと図を結ぶ表は持たない。
利用者の画面（学習モードの正誤と解説、結果）も、同じ部品（`components/markdown.tsx`）で図を出す。
図は押すと新しいタブで開く（PDF は PDF を開く）。狭い画面では縮んで細部が読めないため、開いた先で拡大して見る。取れない図は、代わりの文字を出す。

管理画面のクイズの編集では、「図を描く」で draw.io（`embed.diagrams.net`）を開き、描いた図を置いて本文に入れる（`components/admin/figure-editor.tsx`）。
「画像・PDF を入れる」は、選んだファイルを上げて本文に入れる（`lib/figure-upload.ts`）。画像は本文の中に出す。
PDF は、1 ページ目の画像と、その下にファイル名を文字にした開くリンクを入れる。描き直せるのは draw.io の図だけ。

- draw.io とは `postMessage` でやり取りする。**受け取るのは、埋め込んだ draw.io の window からのメッセージだけ。** 送り元（origin）と window の両方を確かめる
- 図のデータはブラウザの中で扱われ、draw.io のサーバーには送られない。draw.io の画面そのものは `embed.diagrams.net` から読み込む
- 描き直した図は新しい ID で置き、本文の参照を差し替える。前の図は消さない。保存する前に編集をやめると、保存済みの解説は前の図を指したままのため

鍵を入れ替えるときは、`modules/figures` に新しい鍵の組を足してキーグループに加え、アプリのタスクの鍵を替えてデプロイしてから、古い公開鍵を外す。
発行済みの URL は最長 10 分で切れる。

中身を見るときは、バケットを直接読む。**CloudFront の URL は、API が出したものでないと開けない。**

```bash
cd infra/terraform/envs/dev
aws s3 ls "s3://$(terraform output -raw figures_bucket_name)/svg/" --recursive
```

#### 通知の設定（SSM）

テナントの管理者が、管理画面の「通知」で Slack の Incoming Webhook の URL を設定する（[ADR-0022](adr/0022-publish-quiz-events-through-outbox-and-notify-slack-per-tenant.md)、DEV-102）。

```
管理者 → web の proxy → quiz-service ─┬─ SSM Parameter Store（SecureString）: URL
                                      └─ quiz.slack_webhooks: 設定したという印と日時
```

- **URL は、画面にも API の応答にもログにも出さない。** `GET` は設定したかどうかと日時だけを返す。変えたいときは新しい URL で置き換える
- URL は `/quiz-app/dev/tenants/{テナントの ID}/slack-webhook-url` に置く。**アプリのロールは、この名前への書き込みと削除だけを持ち、読めない。**
  読むのは notification-service だけ（DEV-98）
- 設定したかどうかは、SSM ではなく DB の印で答える。SSM に問い合わせるには読む権限が要り、AWS 管理のキー（aws/ssm）では値まで読めてしまう
- `https://hooks.slack.com/` の下を指し、英数字と `/`・`_`・`-` だけでできた URL だけを受け付ける（`SlackWebhookUrl`）。任意の URL を許すと、Lambda が管理者の指定した先へ要求を送る踏み台になる
- SSM への書き込みは、印を書く DB のトランザクションの中で行う。SSM が失敗すれば印も残らない（503 を返す）
- URL は Terraform を通らないため、state にも残らない
- ローカルは LocalStack の SSM に置く。再起動で消える

置かれているかどうかは、名前の一覧で確かめる。**値は読まない。**

```bash
aws ssm describe-parameters --parameter-filters "Key=Name,Option=BeginsWith,Values=/quiz-app/dev/tenants/" \
  --query 'Parameters[].[Name,LastModifiedDate]' --output table
```

#### イベント（EventBridge）

`modules/events` で作る（[ADR-0022](adr/0022-publish-quiz-events-through-outbox-and-notify-slack-per-tenant.md)、DEV-97）。

```
quiz-service（Outbox。コミットの直後と拾い直し）→ EventBridge のカスタムバス（quiz-app-dev。アーカイブ 7 日）→ ルール → notification-service（DEV-98）
```

- 既定のバスは使わない。アプリのロールが送れるのは、このバスだけ（`events:PutEvents`）
- ECS のタスクはパブリック IP から EventBridge へ出る。VPC Endpoint は要らない（ADR-0013）
- バスの名前は、アプリのタスク定義の環境変数（`EVENTS_BUS_NAME`）で渡す。Terraform で変えたら、デプロイを手で流して反映する（[デプロイ](#デプロイ)）
- **全イベントをログに流すルールは置かない。** イベントには問題文の冒頭とテナントの名前が入る。テナントのクイズの内容を、運用者のログに残さない

届いたかどうかは、アーカイブのイベント数で確かめる。数は少し遅れて増える。

```bash
cd infra/terraform/envs/dev
aws events describe-archive --archive-name "$(terraform output -raw events_archive_name)" \
  --query '[State,EventCount,SizeBytes]'
```

拾い直しが動いたかは、アプリのログ（`/ecs/quiz-app-dev/quiz-service`）の「送れていなかったイベントを拾い直しました」で分かる。

#### 通知（notification-service）

`modules/notification-service` で作る（[ADR-0022](adr/0022-publish-quiz-events-through-outbox-and-notify-slack-per-tenant.md)、DEV-98）。
コードは `services/notification-service`（Kotlin、Spring は使わない）。

```
カスタムバス → ルール（通知するものだけ）→ Lambda（非同期。VPC の外。Java 21 / arm64 / 512 MB）
  ├ SSM Parameter Store: テナントの Webhook の URL を読む（無ければ何もしない）
  ├ DynamoDB: イベントの ID で重複を捨てる
  └ Slack（Incoming Webhook、Block Kit）
送れなかったもの → SQS（DLQ、14 日）→ CloudWatch のアラーム → SNS → メール
```

- **何を通知するかは、ルールが決める**（`event-pattern.json`）。公開の状態の `QuizCreated` と `QuizUpdated`、`QuizPublished`、公開のものを含む `QuizzesImported`。
  下書きの編集と、公開を下書きに戻したことは知らせない。絞り込みは `EventPatternTest` が LocalStack の EventBridge に同じ JSON を当てて確かめる
- 通知には、何が起きたか、問題文の冒頭、テナント、カテゴリ、管理画面へのリンクを載せる（`SlackMessages`）。
  管理者が書いた文字の `<` `>` `&` は書式として読ませない。`<!channel>` のような全員への呼び出しを、問題文から作れないようにする
- **Webhook の URL はログに出さない。** 通信の例外もつながない。例外の文に URL が入ると、Lambda が失敗として書くログに残る
- 送る前にも、URL が `https://hooks.slack.com/` の下を指すかを確かめる。リダイレクトはたどらない
- 重複は DynamoDB の条件付きの書き込みで捨てる（`DynamoDbDeliveries`）。「処理中」として書いてから送り、送れたら「済み」にする。記録は TTL で 7 日後に消える（アーカイブと揃える）
  - **処理中の期限は 1 分。** Lambda の時間切れ（30 秒）より長く、非同期呼び出しの再試行の間隔（約 1 分）より短くする。
    ADR-0022 の 5 分では、時間切れで落ちたときに 2 回の再試行がどちらも「処理中」として捨てられ、DLQ にも入らずに通知が消える
- Slack が 429・5xx を返したとき、通信に失敗したときは、記録を消して例外で終わる。Lambda が 2 回まで再試行し、尽きたら DLQ に入る。
  ほかの 4xx（Webhook が消された、など）は、ログに残して終わる
- 知らない版のイベントは、例外で終わらせて DLQ に残す。受け手を直してから、アーカイブから流し直す
- 起動の速さとメモリ（DEV-98 で dev で測った。512 MB）: 起動したばかりの環境では、初期化 1.2 秒と処理 5.6 秒（SDK と TLS の初回の準備）。
  続けて呼ばれた環境では 0.4 秒。使ったメモリは 206 MB。通知は急がないため、SnapStart は入れていない
- **DLQ に 1 件でも入ると、メールが届く。** 送り先は、ほかのアラームと共通のトピック（[アラーム](#アラーム)）

**コードは Terraform では載せ替えない。** 関数を作るときにだけ zip を読む（`package_path`）。以後は、develop へのマージでデプロイが載せる（[デプロイ](#デプロイ)、DEV-99）。
quiz-service の ECS と同じく、Terraform が持つのは関数の形（ロール、環境変数、メモリなど）までで、どのコードを動かすかは持たない（ADR-0015 と同じ分け方）。

```bash
./gradlew :services:notification-service:buildZip   # 関数を作る apply の前に要る
```

ログは CloudWatch Logs の `/aws/lambda/quiz-app-dev-notification-service`（14 日）。届いたイベントごとに「知らせました」「通知先が設定されていないため、知らせません」などが 1 行出る。

DLQ に入ったものは、中身を見て原因を直してから、バスのアーカイブから流し直す（重複は捨てられる）。見終えたものは、DLQ から消す。

```bash
cd infra/terraform/envs/dev
aws sqs receive-message --queue-url "$(terraform output -raw notification_dlq_url)" \
  --max-number-of-messages 10 --visibility-timeout 0 --query 'Messages[].Body'
```

**ローカル**では、LocalStack に手で載せる。既定では Slack へ送らず、送る内容を Lambda のログに出す（`SLACK_DELIVERY=log`）。
Webhook は画面の「通知」で、`https://hooks.slack.com/services/...` の形の URL を設定しておく（LocalStack の SSM に入る）。

```bash
docker compose up -d
./gradlew :services:notification-service:buildZip
services/notification-service/scripts/deploy-localstack.sh
aws --endpoint-url http://localhost:4566 logs tail /aws/lambda/quiz-app-local-notification-service --follow
```

- LocalStack は再起動で中身が消える。そのたびにスクリプトを流し直す
- 本当に Slack へ送るときは、`SLACK_DELIVERY=send` を付けてスクリプトを流す
- LocalStack は、Lambda に自分を指す `AWS_ENDPOINT_URL` を渡す。関数のコードは接続先を持たず、SDK がこれを読む

#### 技術ニュースの下書き（news-quiz-drafter）

`modules/news-quiz-drafter` で作る（[ADR-0031](adr/0031-draft-quizzes-from-official-tech-news-with-bedrock.md)、DEV-161）。コードは `services/news-quiz-drafter`（Kotlin、Spring は使わない）。

```
EventBridge Scheduler（毎日 7:00、日本時間）→ Lambda（Java 21 / arm64 / 512 MB）
  ├ AWS の What's New の RSS を読む（見出しと説明だけ。DTD は読まない）
  ├ Bedrock（Haiku 4.5、グローバルの推論プロファイル）: 選ぶ → 書く → 確かめる。答えは道具（tool）の入力として JSON で受け取る
  └ S3（quiz-app-dev-news-quizzes）の inbox/ に置く。読んだ発表は state/seen.json に 30 日残す
quiz-service が、使われたときに inbox/ を読んで取り込む（[技術ニュースからの下書き](#技術ニュースからの下書き)）
```

- **Bedrock を呼べるのは、この関数のロールだけ。** モデルは Haiku 4.5 の推論プロファイルに限る
- 1 回に最大 3 件。受け箱に 30 件たまっていれば、Bedrock を呼ばずに終わる
- 失敗しても、やり直さない（Scheduler も Lambda の非同期呼び出しも 0 回）。アラームが鳴り、次の日に前の回より新しい発表から作る
- 解説の最後の出典のリンクは、AI に書かせずにコードで足す
- 1 回の費用は、ログの「Bedrock n 回（入力 n、出力 n トークン）」で確かめる。Haiku 4.5 は 100 万トークンあたり入力 1 ドル、出力 5 ドル
- Anthropic のモデルは、アカウントで一度、利用目的（use case）の届け出が要る。無いと `Model use case details have not been submitted` で失敗する
- **コードは Terraform では載せ替えない。** 関数を作るときにだけ zip を読む（`./gradlew :services:news-quiz-drafter:buildZip` を先に流す）。
  以後は、develop へのマージでデプロイが載せる（[デプロイ](#デプロイ)、DEV-163）
- 同時に動くことは止めていない。アカウントの Lambda の同時実行の上限が 10 で、1 つも予約できないため（DEV-163）。
  手で起動した回が毎日の回と重なると、同じ発表から下書きが 2 つでき、Bedrock の費用も重なる。7:00 の前後に手で起動しない

```bash
cd infra/terraform/envs/dev
FUNCTION=$(terraform output -raw news_quiz_drafter_function_name)

# 手で 1 回動かす（Bedrock を呼ぶ）。結果はログに出る
aws lambda invoke --function-name "$FUNCTION" --payload '{}' --cli-binary-format raw-in-base64-out /dev/stdout
aws logs tail "/aws/lambda/$FUNCTION" --since 10m

# 初期化できるかだけを確かめる（Bedrock は呼ばない）
aws lambda invoke --function-name "$FUNCTION" --payload '{"check":true}' --cli-binary-format raw-in-base64-out /dev/stdout

# 受け箱の中身
aws s3 ls "s3://$(terraform output -raw news_quizzes_bucket_name)/inbox/"
```

#### デプロイ

develop にマージすると、CI（`ci.yml`）のチェックが通ったあとに、`deploy.yml` が dev に載せる
（[ADR-0015](adr/0015-deploy-by-registering-task-definitions-from-ci.md)）。

```
notification-service（zip を作る → 関数に載せる → 1 度呼んで確かめる）
→ イメージを作る（arm64）→ ECR に push → マイグレーション（単発タスク。変更があるときだけ）→ サービスの入れ替え
→ news-quiz-drafter（zip を作る → 関数に載せる → 1 度呼んで確かめる。dev だけ）→ web のビルド（Amplify）→ スモークテスト
```

- **dev で動いているものと比べて、変わったほうだけを載せる**（DEV-79）。動いているもののコミットから develop の先頭までに、
  quiz-service は `backend`、web は `frontend` のパス（`.github/path-filters.yml`）が変わっていれば載せる。ドキュメントだけの変更では何もしない
  - 動いているもののコミットは、quiz-service はサービスのタスク定義のイメージのタグ、web は最後に成功した Amplify のビルドから取る（`.github/scripts/deployed-commits.sh`）
  - 直前の push との差で決めると、続けてマージして待ちの実行が取り消されたとき（[CI](#ci)）、その分が載らない。
    動いているものと比べれば、次の実行がまとめて載せる。デプロイが失敗したときも、次の実行が載せ直す
  - 動いているもののコミットが分からないときは、載せる。動いているほうが新しいときは、載せない（古い実行をやり直しても、新しいものを上書きしない）
- **notification-service は、`notification` のパスが変わったときだけ載せる**（DEV-99）。quiz-service だけを変えたときは、関数に触れない
  - **quiz-service より先に載せる。** イベントの受け手は、新しい版を読めるようにしてから送る側を替える（ADR-0022）
  - 載せたコミットは、関数のタグ `DeployedCommit` に残す。Terraform はこのタグを無視する（`envs/dev/versions.tf` の `ignore_tags`）。
    説明（description）や環境変数に書くと、デプロイのロールに関数の形を変える権限（`UpdateFunctionConfiguration`）が要る
  - 載せたあと、知らない種類のイベントで 1 度呼び、起動できるか（環境変数、依存の jar、AWS のクライアント）を確かめる。何もせずに返るので、Slack には送らない
  - **確かめるのに失敗しても、前のコードには戻らない。** その間に届いたイベントは再試行のあと DLQ に入り、メールが届く。
    直したものが載ったら、アーカイブから流し直す。dev だけのため、版とエイリアスで切り替える仕組みは入れていない
  - 失敗したときはタグを書かない。次のデプロイが、直したものを載せ直す
- **news-quiz-drafter は、`news-quiz-drafter` のパスが変わったときだけ載せる**（DEV-163）。載せ方とコミットの残し方は notification-service と同じ（`.github/scripts/deploy-lambda.sh`）
  - **quiz-service の後に載せる。** 受け箱の下書きを読む側を、先に替える
  - 確かめるときは `{"check":true}` で呼ぶ。初期化できることだけを確かめて返り、RSS も Bedrock も呼ばない
  - **関数は dev にだけある**（[ADR-0031](adr/0031-draft-quizzes-from-official-tech-news-with-bedrock.md)）。prod では、`drafter=deploy` を指定しても載せない
- **マイグレーションは、DB に流れるもの（`migration` のパス）が変わったときだけ流す**（DEV-88）。変わっていなければ、単発タスクを飛ばす（約 1.6 分）。
  飛ばしたかどうかは、デプロイのジョブのサマリーに出る
  - 比べる相手は、quiz-service の動いているもののコミット。**そのコミットまでのマイグレーションは、流し終わっている。**
    サービスは、マイグレーションが成功してからしか替わらないため
  - 動いているもののコミットが分からないときは、流す
  - 手で流すときは `migration=run` で必ず流せる。**飛ばす指定はない。** DB に流れるものを変えたコミットを流さずに載せると、
    それが動いているものになり、以後は差がないとして流れなくなる
- **マイグレーションが失敗したら、サービスは替えない。** 入れ替えで起動に失敗し、前のリビジョンに戻ったときも失敗にする
- タスク定義は、ファミリーの最新のリビジョンからイメージだけを差し替えて登録する。
  **Terraform で形（環境変数など）を変えたら、デプロイを手で流して反映する**（コミットが同じでも載せるよう、`backend=deploy` を指定する）。
  マイグレーションのタスク定義の形を変えたときは、`migration=run` も付ける。付けないと、DB に流れるものが同じなので飛ばす
- 後から始まったデプロイは、先のものが終わるまで待つ。途中で止めない
- **止まっている間にデプロイすると、1 つ起動してから載せる。** 止めたままでは、スモークテストで確かめられないため。
  web だけを載せるときも、スモークテストの前に起こし、API が答えるまで待つ（DEV-153。web だけのデプロイで、止まった API に当たって落ちた）。
  **dev では、スモークテストが通ったらすぐ止め直す**（DEV-231）。以前は使われなければ 30 分後に止まるのを待っていた。
  載せる前から動いていたとき（使っている途中）は止めない。載せる前に止まっていれば、デプロイの途中に「サーバーを起動する」で起こしていても止める。そのときは起こし直す。
  Aurora は最後の DB の要求から 30 分で一時停止するため、止め直しても変わらない。減るのは ECS の Spot とパブリック IPv4 の約 30 分（1 回 0.005 ドル前後）
- 失敗すると GitHub から通知が届く。マイグレーションのログは CloudWatch Logs の `migrate/quiz-service/<タスク ID>` にある
- イメージのタグはコミットの SHA（先頭 12 桁）。ECR には直近 10 個が残る
- マージから載り終えるまで約 9 分（イメージ 2 分、quiz-service 5 分、web 2 分）。起動に失敗して前のリビジョンに戻るときは、失敗が分かるまで 15 分ほどかかる

手で流すとき（形を変えたあと、失敗をやり直すときなど）。`backend`、`frontend`、`notification`、`drafter` は `auto`（動いているものと比べる）/ `deploy`（必ず載せる）/ `skip`（載せない）、
`migration` は `auto` / `run`（必ず流す）を指定できる。

```bash
gh workflow run deploy.yml --ref develop                                     # 動いているものと比べて、変わったほうを載せる
gh workflow run deploy.yml --ref develop -f backend=deploy -f frontend=skip  # quiz-service だけを載せ直す（形を変えたあと）
gh workflow run deploy.yml --ref develop -f backend=deploy -f frontend=skip -f migration=run  # マイグレーションも流し直す
gh workflow run deploy.yml --ref develop -f backend=skip -f frontend=skip -f notification=deploy  # notification-service だけを載せ直す
gh workflow run deploy.yml --ref develop -f backend=skip -f frontend=skip -f drafter=deploy  # news-quiz-drafter だけを載せ直す
```

GitHub Actions が使えないときは、手元から同じスクリプトで流せる。

```bash
cd infra/terraform/envs/dev
REPO=$(terraform output -raw quiz_service_ecr_repository_url)
TAG=$(git rev-parse --short=12 HEAD)

aws ecr get-login-password | docker login --username AWS --password-stdin "${REPO%%/*}"
docker build --platform linux/arm64 -f ../../../../services/quiz-service/Dockerfile -t "$REPO:$TAG" ../../../..
docker push "$REPO:$TAG"
../../../../.github/scripts/deploy-quiz-service.sh quiz-app-dev quiz-service quiz-app-dev-quiz-service-migrate "$REPO:$TAG"

# notification-service
(cd ../../../.. && ./gradlew :services:notification-service:buildZip)
../../../../.github/scripts/deploy-lambda.sh "$(terraform output -raw notification_function_name)" \
  ../../../../services/notification-service/build/distributions/notification-service.zip "$(git rev-parse HEAD)" \
  '{"detail-type":"DeployCheck","detail":{}}' notification-service

# news-quiz-drafter
(cd ../../../.. && ./gradlew :services:news-quiz-drafter:buildZip)
../../../../.github/scripts/deploy-lambda.sh "$(terraform output -raw news_quiz_drafter_function_name)" \
  ../../../../services/news-quiz-drafter/build/distributions/news-quiz-drafter.zip "$(git rev-parse HEAD)" \
  '{"check":true}' news-quiz-drafter
```

**GitHub Actions は OIDC でロールを引き受ける。アクセスキーは使わない**（`modules/deploy-role`）。

- 引き受けられるのは、このリポジトリの Environment `dev` で動くジョブだけ。`dev` は develop からしか使えない（GitHub の設定）
- ロールにできるのは、ECR への push、2 つのタスク定義の登録、マイグレーションの起動、サービスの更新、Amplify のビルドの起動、
  notification-service と news-quiz-drafter（dev だけ）の関数のコードの載せ替え（と、確かめるための呼び出し、`DeployedCommit` のタグ）だけ。ほかの Lambda には触れない
- OIDC のプロバイダはアカウントに 1 つだけ作れる。`infra/terraform/account` に置いている

Environment `dev` には、次を置く。値は Terraform の出力から入れる。

| 名前 | 種類 | 値 |
| --- | --- | --- |
| `AWS_ROLE_ARN` | secret | 引き受けるロール |
| `AUTH_CLIENT_SECRET` | secret | web のクライアントのシークレット。スモークテストがトークンを取るのに使う |
| `SMOKE_USER_PASSWORD` | secret | スモークテストの利用者のパスワード |
| `AMPLIFY_APP_ID` | variable | ビルドを起動する Amplify のアプリ |
| `AUTH_CLIENT_ID` | variable | web のクライアント |

```bash
cd infra/terraform/envs/dev
gh secret set AWS_ROLE_ARN --env dev --body "$(terraform output -raw deploy_role_arn)"
gh secret set AUTH_CLIENT_SECRET --env dev --body "$(terraform output -raw auth_client_secret)"
gh secret set SMOKE_USER_PASSWORD --env dev --body "$(terraform output -raw smoke_user_password)"
gh variable set AMPLIFY_APP_ID --env dev --body "$(terraform output -raw web_amplify_app_id)"
gh variable set AUTH_CLIENT_ID --env dev --body "$(terraform output -raw auth_client_id)"
```

クライアントのシークレットやスモークテストの利用者を作り直したら、secret も入れ替える。

**環境を作り直すときは、先にイメージを push し、そのタグを `quiz_service_image_tag` に入れて apply する。**
この値はサービスを作るときにだけ使う。以降は変えても、動くタスクは替わらない。
**最初のデプロイは `-f backend=deploy -f migration=run` で流す。** このタスクはマイグレーションを経ずに動き始めるため、
「動いているもののコミットまでは流し終わっている」が成り立たず、`auto` では DB が空のままマイグレーションを飛ばしうる。

#### リリース

**develop から main への PR がリリース**（DEV-134、[ADR-0024](adr/0024-run-prod-in-same-account-and-launch-at-release.md)）。
dev と同じワークフロー（`deploy.yml`）と同じスクリプトで、prod に載せる。違いは名前（`quiz-app-prod`）と Environment だけ。

```
develop → main の PR（タイトルは「release: <内容>」）→ CI → マージ → CI（main）→ deploy-prod が承認を待つ
→ 承認 → notification-service → マイグレーション → quiz-service → web → スモークテスト → リリース（タグ release-<日時>）
```

1. develop で dev に載り、スモークテストが通っていることを確かめる
2. develop から main への PR を作る。**マージは「merge」で行う**（squash しない）。squash すると main と develop の履歴が分かれ、次のリリースの PR に同じ変更が並ぶ
3. マージすると、main の CI が通ったあと、`deploy-prod` が Environment `prod` の承認を待つ。Actions の画面で、載せるコミットを確かめて承認する
4. 載せ終わると、リリース（`release-<日時>` のタグと、前のリリースからの PR の一覧）ができる。何も載せなかった（ドキュメントだけ）ときは作らない

承認から載せ終わるまで 11〜13 分（DEV-135 で測った）。最初のリリースの内訳は、notification-service 1.5 分、イメージ 2 分、マイグレーションと quiz-service 6 分、web 3 分、スモークテスト 30 秒。

- **Environment `prod` は main からだけ使える。** develop や PR のジョブは、prod のロールを引き受けられない（`modules/deploy-role` の信頼の条件が Environment で絞る）
- prod を手で流すときは `gh workflow run deploy.yml --ref main -f environment=prod`。これも承認を待つ。手で流したときは、リリースを作らない
- **Terraform の変更を含むリリースは、main にマージしたあと、承認する前に apply する。** prod の apply は main から行う（[prod](#prod)）
- 戻すときは、Runbook の「[prod のリリースを戻す](runbook.md#prod-のリリースを戻す)」

Environment `prod` には、次を置く（値は `envs/prod` の Terraform の出力）。名前は dev と同じで、Environment が値を決める。

| 名前 | 種類 | 値 |
| --- | --- | --- |
| `AWS_ROLE_ARN` | secret | `terraform output -raw deploy_role_arn` |
| `AUTH_CLIENT_SECRET` | secret | `terraform output -raw auth_client_secret` |
| `SMOKE_USER_PASSWORD` | secret | `terraform output -raw smoke_user_password` |
| `AMPLIFY_APP_ID` | variable | `terraform output -raw web_amplify_app_id` |
| `AUTH_CLIENT_ID` | variable | `terraform output -raw auth_client_id` |

```bash
cd infra/terraform/envs/prod
gh secret set AWS_ROLE_ARN --env prod --body "$(terraform output -raw deploy_role_arn)"
gh secret set AUTH_CLIENT_SECRET --env prod --body "$(terraform output -raw auth_client_secret)"
gh secret set SMOKE_USER_PASSWORD --env prod --body "$(terraform output -raw smoke_user_password)"
gh variable set AMPLIFY_APP_ID --env prod --body "$(terraform output -raw web_amplify_app_id)"
gh variable set AUTH_CLIENT_ID --env prod --body "$(terraform output -raw auth_client_id)"
```

#### prod

`envs/prod` に置く（DEV-133。[ADR-0024](adr/0024-run-prod-in-same-account-and-launch-at-release.md)）。モジュールは dev と同じで、違いは `envs/prod/main.tf` の値で表す。
値の横のコメントに、dev と違う理由を書いている。

| 項目 | dev | prod |
| --- | --- | --- |
| 名前 | `quiz-app-dev` | `quiz-app-prod` |
| web / API / 図 | `dev.<ドメイン>` / `api.dev.<ドメイン>` / `figures.dev.<ドメイン>` | `quiz.<ドメイン>` / `api.quiz.<ドメイン>` / `figures.quiz.<ドメイン>` |
| VPC | `10.0.0.0/16` | `10.1.0.0/16` |
| Aurora | 止まるまで 30 分、バックアップ 1 日、削除保護なし | 止まるまで 15 分、バックアップ 7 日、削除保護と最終スナップショット |
| ECS | 0.25 vCPU / 1 GB、Fargate Spot。使われなくなったら止める（深夜 2:00 にも止める） | 0.25 vCPU / 1 GB。夜間も止めない |
| ログ | 14 日 | 30 日 |
| 消した図を残す日数 | 7 日 | 14 日 |
| Cognito の利用者 | スモークテスト、デモ、E2E、負荷試験 | スモークテスト、デモ |
| モバイルアプリの戻り先 | `quizapp://` と Expo Go（シミュレータ） | `quizapp://` だけ（DEV-208） |
| シード | デモ、デモのテナントの土台、スモークテスト（`dev`） | デモのテナントの土台、スモークテスト（`prod,smoke,demo`） |
| AI の下書き（news-quiz-drafter） | 動かす | 動かさない。デモの「AWS の最新情報」は、prod では作らない（DEV-256。[デモのクイズを増やす](#デモのクイズを増やす)） |
| Amplify のブランチ | `develop` | `main` |

- **apply は main から行う。** prod には、リリースしたものと同じ形だけを流す
- `terraform.tfvars` は dev と同じ項目（`domain_name`、`quiz_service_image_tag`、`alarm_email`）。書き方は `envs/prod/terraform.tfvars.example`
- **公開してからは、quiz-service のタスクを 1 つ動かし続ける**（DEV-192）。公開までは 0 にしていた（ADR-0024 の B-1、DEV-135）。タスクの数は Terraform が無視するため、CLI で変える。
  公開の前に確かめたことは、Runbook の「[prod の公開前の点検](runbook.md#prod-の公開前の点検)」にある。作り直したときも同じ一覧で確かめる

  ```bash
  aws ecs update-service --cluster quiz-app-prod --service quiz-service --desired-count 0   # 止める
  aws ecs update-service --cluster quiz-app-prod --service quiz-service --desired-count 1   # 動かす
  ```

- **リリースすると、止めていても 1 つ起動する。** スモークテストで確かめるため、デプロイが起動してから載せる（[デプロイ](#デプロイ)）
- 止めている間、API は API Gateway が 500 を返す（送り先のタスクがない）。web は Amplify にあるので開ける
- 止めている間も続く費用は、月に 1〜2 ドル（Cloud Map のホストゾーン、Secrets Manager、Aurora のストレージ、ECR のイメージ）。Aurora は使われなければ 15 分で一時停止する
- **デモは、シードが土台（テナント、共有のデモのアカウント、運用者）を入れ、クイズはデモのパックを流して入れる**（DEV-191）。手順は [Runbook](runbook.md#prod-のデモにパックを流す)。
  共有のデモのアカウントのパスワードは `terraform output -raw demo_user_password`（公開する前提。README に載せる）

#### state のバケットを作り直すとき

通常は触らない。バケットごと失った場合だけ、次の順で作る。

1. `bootstrap/backend.tf` を一時的に外し、ローカル state で `terraform init` → `apply`
2. `backend.tf` を戻し、`terraform init -migrate-state` で state をバケットへ移す

## 8. コスト方針

個人で運用する規模のため、常時起動のコストを抑えることを前提に設計する。

- NAT Gateway も VPC Endpoint も使わず、ECS のタスクをパブリックサブネットに置く（[ADR-0013](adr/0013-run-ecs-tasks-in-public-subnets.md)）
  - どちらもタスクを止めても課金が続き、Endpoint は必要な本数 × AZ 数で NAT Gateway より高くなる
  - タスクへの受信は SecurityGroup の参照だけで許し、CIDR では開けない。外からの入口は API Gateway の VPC リンクだけ
  - タスクを IPv6 だけで動かし、パブリック IPv4（1 時間 0.005 ドル）をなくす案は、試して見送った（DEV-183。ADR-0013 の追記）。API Gateway の VPC リンクが、IPv6 だけのタスクに届かない
- Aurora Serverless v2 は **min 0 ACU**（自動一時停止）を採用。一時停止中はストレージ料金のみ
  - 前提: PostgreSQL 16.3 以降 / 無活動時間は 5 分〜24 時間で設定可（dev は 30 分）/ 復帰に約 15 秒
  - **dev は、最後の接続が切れてから 30 分で一時停止する**（DEV-89）。以前は 5 分で、画面を読んだり解説を書いたりしている間に止まり、
    次の操作のたびに復帰（15〜20 秒）を待っていた。ある 1 日で 8 回以上復帰し、30 分ほどの利用の中で 4 回止まっていた。
    30 分なら、待つのは使い始めの 1 回で済む。起きている時間が 1 回の利用ごとに最大 25 分延び、月 2〜4 ドルほど増える見込み
  - **アプリが常時接続を張ると一時停止しない**ため、dev では HikariCP を `minimum-idle: 0` + 短い `idle-timeout` にする
  - 同じ理由で dev では RDS Proxy を使わない
  - イベントの拾い直しは、利用者が DB を使ってから 5 分だけ動く（[イベント](#イベント)）。一時停止までの 30 分より短いため、止まるまでの時間は延びない
  - **AWS Advanced JDBC Wrapper は `wrapperDialect=pg` にする。** Aurora と判定させると、クラスタの構成を見張る接続を
    プールとは別に張り、最後の利用から 15 分ほど保ち続ける。その間は一時停止しない
  - 実測（DEV-50。当時の設定は 5 分）: 最後の接続が切れてから 5 分で一時停止する。止まっている DB への最初の要求は、復帰（約 13 秒）を待って
    約 19 秒で 200 が返る。2 回目からは通常の速さ
  - マイグレーション（Flyway）も、止まっている DB を起こす。接続を試し直す回数を 6 回にしている（`application-migrate.yml`）。
    既定の 0 回では、復帰の途中で失敗する
  - 復帰を待つのはバックエンド。接続プールの `connection-timeout` を、復帰にかかる時間より長くしている（45 秒）。
    プールを作るときの接続の試み（`initialization-fail-timeout`）は外している。デプロイで替わったタスクが止まっている DB に初めてつなぐと、
    既定では 1 回の失敗ですぐに 500 を返す
    24 時間を超えて止まっていると復帰に 30 秒を超えることがある。API Gateway の待ち時間（30 秒）を超えると 504 が返る。間に合わなかった読み込みは、
    画面の再試行（5xx と通信エラーを 2 回まで、`src/app/providers.tsx`）で拾う。止まったあとの最初の操作は、たいてい読み込み
  - **待っている間、画面は 3 秒を過ぎたら案内を出す**（`components/slow-request-notice.tsx`）。スケルトンのままでは、壊れたのか待てばよいのかが分からない。
    TanStack Query の読み込みと保存をまとめて見るため、画面ごとには書かない。遅い理由は画面からは分からないので、DB を起動しているとは言い切らない。
    モバイルも同じ案内を出す（DEV-226。`apps/mobile/src/components/slow-request-notice.tsx`）
  - **ログイン済みの人には、先に起こす仕組み（`POST /api/warm-up`）は効かない**（DEV-226）。開いた直後の要求がそのまま DB を起こすので、先回りできる時間がない。待っている間は上の案内で伝える
  - **出題の画面のカテゴリの一覧と解説図は、quiz-service のメモリから返す**（DEV-233、[ADR-0038](adr/0038-cache-play-reads-in-quiz-service-and-hide-db-resume.md)）。
    ログインした人の要求が毎回引く利用者・テナント・所属もメモリに持つ。DB が止まっていても画面はすぐ出て、同じ画面の「中断中」「今日の復習」の読み込みが裏で DB を起こす。
    変更を受けたら消し（管理の API の変更、参加、退会）、変わりうるものは 5 分ごとに裏で読み直す（`ReadCacheProperties`）。DB を直接書き換えると、その分は残る（最大 5 分）。
    タスクが 1 つであることを前提にしている。テストとローカルの一式（E2E）はメモリに持たない設定で動く。どちらも DB を直接書き換えるため。持ったときの振る舞いは `ReadCacheApiTest` が見る
  - **「始める」も、出題対象が「すべて」ならメモリから返す**（DEV-240、ADR-0038 の 2。`AttemptStart`、`AttemptMemory`）。
    出す問題を公開クイズの候補（メモリ）から選び、挑戦の ID をアプリで決めてすぐ返す。DB への保存は裏で続け、回答・再開・完了・破棄はその保存が終わるまで待つ（25 秒。間に合わなければ 503）。
    中断中の挑戦は利用者ごとにメモリに持ち、重なれば DB を読まずに 409 を返す。まだ持っていない利用者（起動の直後）と、選ぶのに回答が要る出題対象（未回答優先・間違えた問題・あとで見直す・今日の復習）は、今どおり DB で始める。
    出題の画面を開いたときの「中断中」の読み込みで持つので、そのあとの「始める」は DB を待たない。振る舞いは `AttemptStartInMemoryApiTest` が見る
    出題の候補は、カテゴリの一覧を読むときに 1 本の SQL でまとめて読んで持つ（DEV-257）。デプロイでタスクが替わった直後でも、一覧を開いたあとの「始める」は DB を待たない。
    prod で測ると、DB が止まっているときの「始める」は約 2.6 秒で最初の問題が出た。復帰の待ちは、すぐ答えたときの 1 問目の回答に移る（DEV-252）
  - 同時に始めた挑戦は、DB の一意制約で 1 つに絞り、残りを 409 にする（DEV-226）。DB の起動を待っている間は、要求が重なりやすい
  - 一時停止しないときは、`DatabaseConnections` と RDS のイベント（クラスタ単位の「Initiated pause / resume」）を見る。
    接続の中身は Data API で `pg_stat_activity` を読むと分かる。`rdsadmin` の接続は一時停止を妨げない
- 通知は Lambda（イベント時のみ課金）で実装し、常駐サービスを増やさない
- 開発環境の ECS タスクは、使われなくなったら止める（[ECS](#ecsquiz-service)、DEV-153）。以前は深夜（2:00〜8:00）だけ止めていた。
  直近 30 日の dev の費用は約 15 ドルで、ECS とタスクのパブリック IP が半分を占めていた
  - 止めるのは、要求が 30 分ないとき。画面を読んだり解説を書いたりしている間に止まらない長さ（Aurora の一時停止と同じ）
  - Lambda は挟まず、Step Functions から ECS の UpdateService を直接呼ぶ。判断は「デプロイの途中なら止めない」「起動したばかりなら待ってから確かめ直す」だけで、コードを書くほどではない
  - 止まっている間にデプロイしたときは、デプロイが起動する。載せたものが動くかを確かめるため。スモークテストが通ったら止め直す（DEV-231）
- dev の ECS タスクは、0.25 vCPU の Fargate Spot で動かす（DEV-182）。止まっても困らないため
  - 1 時間あたり、0.5 vCPU の Fargate（0.0246 ドル）から、0.25 vCPU の Fargate（0.0145 ドル）、さらに Spot の割引で約 0.0045 ドルになった。
    請求の実績では、vCPU 1 時間 0.01244 ドル、GB 1 時間 0.00136 ドル（約 7 割引）。
    Spot の単価は公開の価格表（Price List API）に載らない。実際の単価は、請求の使用タイプ `APN1-SpotUsage-Fargate-ARM-*` で確かめる
  - Spring の起動は 0.5 vCPU の約 45 秒から、46〜81 秒に延びた。起こしてから API が使えるまでは 85〜122 秒（2 回測った）。待つのは、起こしたときとデプロイのときだけ

止めても課金が続くものがある。dev の月額の目安（東京リージョン、1 か月 730 時間）。

| 費用 | 月額 | 止めている間 |
| --- | --- | --- |
| API Gateway（HTTP API） | 100 万リクエストあたり約 1.3 ドル。dev の量ではほぼ 0 | — |
| EventBridge（カスタムバス、アーカイブ） | 100 万件あたり 1 ドル。アーカイブは GB あたり 0.1 ドル。dev の量ではほぼ 0 | — |
| Cloud Map（タスクの登録） | 約 0.6 ドル（プライベートのホストゾーン 0.5 ドル、登録したタスク 1 つ 0.1 ドル） | 続く |
| Secrets Manager（Aurora のマスター） | 0.4 ドル | 続く |
| 解説図（S3、CloudFront、SSM のパラメータ、us-east-1 の証明書） | ほぼ 0。CloudFront は月 1 TB と 1,000 万リクエストまで無料枠、SSM の標準のパラメータと ACM は無料 | 続く |
| 通知（Lambda、DynamoDB、SQS） | イベントの数だけで、dev の量ではほぼ 0 | — |
| 技術ニュースからの下書き（Bedrock の Haiku 4.5、Lambda、S3） | 1 日最大 3 件で、月 約 1 ドル（[ADR-0031](adr/0031-draft-quizzes-from-official-tech-news-with-bedrock.md)）。確かめていない下書きがたまると止まる | — |
| 分散トレース（X-Ray、コレクタ） | 月 10 万件の記録まで無料。コレクタは quiz-service のタスクの中で、タスクの費用は増えない | — |
| アラームとダッシュボード（CloudWatch のアラーム 7 つ、メトリクスフィルタのメトリクス 4 つ、ダッシュボード 1 つ、SNS） | ほぼ 0。アラーム 10 個とメトリクス 10 個までは無料枠。超えるとアラーム 1 つ 0.1 ドル、メトリクス 1 つ 0.3 ドル | 続く |
| Route 53 のホストゾーン | 0.5 ドル。このアプリ以外のレコードと共有 | 続く |
| Aurora のストレージ、ECR のイメージ | GB あたり 0.12 ドル / 0.10 ドル。どちらも数 GB 以下 | 続く |
| ECS のタスク（0.25 vCPU / 1 GB、arm64、Fargate Spot） | 動いている時間だけ。Fargate なら 1 時間 0.0145 ドル。Spot は需給で変わり、実績は 1 時間約 0.0045 ドル | 止まる |
| タスクのパブリック IPv4 | 動いている時間だけ。1 時間 0.005 ドル（常時なら月に約 3.7 ドル） | 止まる |
| 使われていないときに止める（アラーム、EventBridge、Step Functions） | ほぼ 0。Step Functions は、アラームが鳴ったときに 1 回動くだけ（状態の遷移 1,000 回あたり 0.025 ドル） | 続く |
| Aurora の ACU | 使った分だけ（1 ACU 時 0.15 ドル） | 一時停止すれば 0 |
| Amplify | ビルド（1 分 0.01 ドル）と SSR の実行。使った分だけ | — |

**止められない費用は、月に数ドルに収まる。** 以前は ALB がパブリック IPv4 を含めて月に約 25 ドルかかり、使っていなくても減らなかった（[ADR-0019](adr/0019-expose-api-through-api-gateway-http-api.md)）。
- **prod は、公開（Phase 7）のときから常時動かす**（[ADR-0024](adr/0024-run-prod-in-same-account-and-launch-at-release.md)）。見に来た人を、起動の 2〜3 分も待たせない。
  費用は、請求の実績から見積もり直して決めた（DEV-155）。0.5 vCPU のままでは、prod が月に約 24〜27 ドル、dev が約 10〜15 ドル（開発でよく起きている）で、予算を超える

  | prod の費用（月） | 0.5 vCPU、Aurora は 60 分で一時停止 | 0.25 vCPU、Aurora は 15 分で一時停止（いま） |
  | --- | --- | --- |
  | ECS のタスク | 約 18 ドル | 約 10.6 ドル（1 時間 0.0145 ドル） |
  | タスクのパブリック IPv4 | 約 3.7 ドル | 約 3.7 ドル |
  | Aurora の ACU | 2〜4 ドル（見に来るたびに 1 時間分） | 1〜2 ドル |
  | 止められないもの（Secrets Manager、Cloud Map、ストレージなど） | 約 1.5 ドル | 約 1.5 ドル |
  | 合計 | 約 24〜27 ドル | 約 17〜18 ドル |

  - **dev と合わせて約 27〜32 ドル。** 予算（月 30 ドル）は変えず、超えた月は予算の通知で気づく。dev が多く起きている月は超えうる
  - 0.25 vCPU では、起動が遅くなる（Spring の起動は、dev の 0.5 vCPU で約 45 秒、0.25 vCPU で 46〜81 秒）。起動するのはリリースのときだけで、ヘルスチェックの猶予（180 秒）に収まる
  - 採らなかったもの: 予算を上げる（構成で下げられるうちは下げる）、prod も使われなくなったら止める（見に来た人が最初に待つ）、Fargate Spot（止められると、タスクが 1 つのため使えなくなる）
  - **公開のあと 2 週間の実績（Cost Explorer、タグ `Env`）は、合わせて月に約 31 ドル（税を除く）。** 予算の境目にある

    | 環境 | 1 日あたり | 月に直すと | 内訳 |
    | --- | --- | --- | --- |
    | prod | 約 0.72 ドル | 約 22 ドル | ECS 約 10.6、パブリック IPv4 約 3.6、Aurora 約 6.6（ACU が 1 日 1 ACU 時前後で約 5、残りはストレージと I/O）、Amplify と Secrets Manager 約 1 |
    | dev | 約 0.24 ドル | 約 7 ドル | Aurora の ACU が大半。開発しない日は約 0.015 ドルで、起きているのは開発の日だけ |
    | タグなし | — | 約 1.5 ドル | Route 53 約 1 ドル、技術ニュースからの下書き（Bedrock）約 0.5 ドル |

  - 見積もりより高いのは prod の Aurora の ACU（見積もり 1〜2 ドル）。見に来た人のほか、トップで先に起こす仕組み（DEV-217）や自分の確認でも起き、
    起きるたびに一時停止までの 15 分の分もかかる
  - **何が起こしたかを調べた（DEV-232）。見に来た人以外の分で、減らせるものはほとんどない。** 公開のあと 2 週間の起動 52 回を、RDS のイベント（Initiated resume）と、
    起動を待った要求のログで突き合わせた。ログインした人の画面が約 36 回、パックの投入が 6 回、AWS の内部の処理（`due to database background activity`）が 4 回、
    リリースで替わったタスクの起動が 2 回、トップの先起こしが 1〜2 回。ルートのない要求でも、テナントの解決（`TenantResolutionFilter`）がルートを選ぶ前に DB を引く。2 週間で 1 回だけ
  - 1 回起こすと約 0.35 ACU 時（約 0.05 ドル）かかり、費用は起こした回数にほぼ比例する。起動の直後に ACU が 1.5〜2 まで上がって 6〜15 分続き、
    そのあと 0.5 のまま一時停止までの 15 分を待つ（`ServerlessDatabaseCapacity`）。回数を減らすなら、一覧と出題を DB を通さずに配る（DEV-233）
  - dev は、使われなくなったら止める仕組み（DEV-153）と Spot（DEV-182）の前（1 日約 0.9 ドル、月に約 27 ドル）から下がった。デモの入口を prod に替えたこと（DEV-192）による差は見えない。
    もともと見に来た人が dev を起こすことは少なく、dev の費用は開発した日数で決まる（公開の前の 10 日は 1 日約 0.17 ドル、公開のあとは開発が多く約 0.24 ドル）
  - 予算を超えそうな月の選択肢は、DEV-199 にまとめている
- **予算は月 30 ドル。** 実績が 85% と 100% を超えたとき、月末の予測が 100% を超えたときにメールで届く。件名から日本語にして送る（[アラーム](#アラーム)）
  （`infra/terraform/account`）。通知先は公開リポジトリに載せないため、`terraform.tfvars`（Git の管理外）で渡す
  - 予測でも知らせるのは、月の途中で止める判断をするため。実績だけだと、気づいたときには超えている
  - クレジットと返金は差し引かずに数える。相殺されて、使った量が見えなくなるのを避ける
- 全リソースに付けている `Project` / `Env` のタグで、Cost Explorer から環境ごとの費用を見る（コスト配分タグ）

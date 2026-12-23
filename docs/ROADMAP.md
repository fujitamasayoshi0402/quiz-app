# ロードマップ

このドキュメントは **何をどの順番で作るか、そしてなぜその順番なのか** を示すものです。
個々の技術選定の根拠は [ADR](adr/) に、開発規約は [開発ガイドライン](development-guidelines.md) に、
日々のタスクは Jira に分離しています。

## なぜこの順序で作るのか

多機能なアプリを一度に設計すると、完成するまで誰にも見せられない期間が長くなります。
そこで本プロジェクトでは「**常にデプロイ可能で、常にデモできる状態**」を維持することを最優先に、次の順序を採りました。

1. **ローカルで動く最小のクイズアプリを先に作る**（Phase 1）
   認証も AWS も後回しにして、まずドメインの中心である「出題と採点」を固める。ここが曖昧なまま基盤を作ると、後の手戻りが最も大きい。
2. **機能を増やす前に AWS へ載せて CI/CD を通す**（Phase 2）
   デプロイを最後に回すと、インフラ起因の問題が締め切り直前に集中する。早い段階でパイプラインを通し、以降は「マージすれば動く」状態を保つ。
3. **認証は動くものができてから差し替える**（Phase 3）
   パスキー（WebAuthn）は実装コストが読みにくい。スタブ認証で先に業務ロジックを完成させ、認証は独立した差し替え作業にする。
4. **サービス分割は最後に行う**（Phase 5）
   マイクロサービスを最初から細かく割ると、ドメイン境界が固まる前に分割線を引くことになり、結合と手戻りを招く。
   まずは単一サービス内でモジュールとして実装し、**DB スキーマとドメインイベントで境界だけ先に引いておく**。実際の物理分割は、境界が安定してから判断する。
   回答・採点は、判断の結果として分けないことにした（[ADR-0023](adr/0023-keep-answer-as-module-in-quiz-service.md)）。
5. **運用（監視・テスト・Runbook）を作り込んでから公開する**（Phase 6 → 7）
   動くことよりも「運用を説明できること」を重視する。

---

## Phase 0: 準備 ✅ 完了

**ゴール: 開発を始められる状態**

- [x] GitHub リポジトリ `quiz-app` 作成（Public。Free プランでは Private だとブランチ保護が使えないため）
- [x] ブランチ保護（Rulesets: main / develop への直 push・force push・削除を禁止、PR 必須）
- [x] `.gitignore` / README.md
- [x] 必須ステータスチェックを Ruleset へ追加（集約ジョブ `ci` のみを指定）
- [x] monorepo のディレクトリ雛形 + `.editorconfig`
- [x] Jira プロジェクト作成（課題キー `DEV`）
- [x] Phase 単位で Epic を登録
- [x] GitHub ↔ Jira 連携（Smart Commits）
- [x] ADR-0001〜0005（ADR の採用 / Kotlin + Spring Boot / Next.js / サービスの段階的分割 / Cognito パスキー）
- [x] 要件整理: [ユースケース・画面一覧・URL 構成](requirements.md)、[ER 図初版](domain-model.md#er-図初版)
- [x] カテゴリと難易度の持ち方を決定（[ドメインモデル](domain-model.md)）
- [x] ローカル環境: mise（Java 21 / Node.js / pnpm）、Docker Compose（PostgreSQL / LocalStack）
- [x] AWS アカウント準備、IAM Identity Center、請求アラート

**成果物**: リポジトリ、ADR 10 本、要件定義・ドメインモデル・ER 図、Jira バックログ

---

## Phase 1: MVP — ローカルで動くクイズアプリ ✅ 完了

**ゴール: 管理者が自分のテナントにクイズを作り、所属ユーザーが解ける**

- [x] DB 設計: [スキーマ定義と制約](db-schema.md)
- [x] テナント配下の全テーブルに `tenant_id` と RLS ポリシーを設定
- [x] **RLS とコネクションプールの検証**: `SET LOCAL` 相当で解決。接続プール 1 本のテストで確認済み
- [x] Flyway マイグレーション
- [x] quiz-service: カテゴリと難易度の CRUD API
- [x] quiz-service: クイズの CRUD API（下書き / 公開の状態を含む）
- [x] quiz-service: 出題 API（カテゴリ / 難易度 / レベルでフィルタ、出題対象・並び・出題数の指定）
- [x] quiz-service: 挑戦と回答 API（挑戦の開始・採点 + 解説返却・結果）
- [x] OpenAPI 定義 + フロントの型を自動生成（コードから生成しスナップショットを固定）
- [x] Next.js: 出題 / 回答 / 結果画面（学習モードと模試モード）
- [x] Next.js: 管理画面（クイズ・カテゴリ・難易度の管理、削除済み一覧からの復活）
- [x] 論理削除と削除済み一覧からの復活（連鎖削除・連鎖復活を含む）
- [x] 回答の中断と再開（挑戦をサーバーに保存。別端末からも再開できる）
- [x] 認証はスタブ（`X-User-Id` ヘッダ）。ロールと所属は DB から引く。Phase 3 で差し替える前提の境界を切っておく
- [x] テナントの選択（所属の数で出し分け、ヘッダから切り替え）
- [x] テスト: ドメイン・ユースケースの単体テスト、Testcontainers による API テスト、カバレッジの計測
- [x] セキュリティテスト: 別テナントの ID を指定したアクセスが結果を返さないことを全エンドポイントで検証
- [x] GitHub Actions: lint / test / build（PR 時）
- [x] `docker compose up` で一発起動
- [x] シードデータ: 各カテゴリ数問ずつの初期クイズ（`dev` プロファイルでのみ投入）

**デモできること**: ローカルでクイズの作成から回答までひと通り

---

## Phase 2: AWS 基盤と継続的デリバリ ✅ 完了

**ゴール: develop への merge で dev 環境に自動デプロイされる**

- [x] Terraform: tfstate バックエンド（S3 + ロック）、環境分割（dev / prod）
- [x] ネットワーク: VPC / Subnet / SecurityGroup。NAT Gateway も VPC Endpoint も使わず、ECS のタスクをパブリックサブネットに置く（[ADR-0013](adr/0013-run-ecs-tasks-in-public-subnets.md)）
- [x] データ: Aurora PostgreSQL Serverless v2（min 0 ACU / 自動一時停止）。アプリとマイグレーションはパスワードを持たず、IAM 認証で接続する（[ADR-0014](adr/0014-connect-to-aurora-with-iam-auth.md)）
- [x] 0 ACU 検証: 一時停止の発動条件、復帰時間、HikariCP の `minimum-idle: 0` 設定、初回アクセスのリトライ
- [x] 実行基盤: ECR、ECS Fargate（arm64）、ALB。スタブ認証の間は、web の proxy だけが知る秘密のヘッダを ALB で確かめる
- [x] 独自ドメインと HTTPS: ACM、Route 53。ALB は HTTPS だけを受ける
- [x] フロント配信の方式: Amplify Hosting（[ADR-0012](adr/0012-serve-frontend-on-amplify-hosting.md)）
- [x] フロント配信: Amplify Hosting で web を dev に配る
- [x] アクセス制限: スタブ認証の間は、画面をベーシック認証で、API を秘密のヘッダで守る
- [x] GitHub Actions: OIDC で AssumeRole、イメージ build/push、マイグレーション（ECS の単発タスク）、ECS デプロイ（[ADR-0015](adr/0015-deploy-by-registering-task-definitions-from-ci.md)）
- [x] マイグレーション: アプリの起動から切り離す（アプリのタスクに DDL の権限を持たせない）
- [x] gitleaks による secret スキャンを CI と pre-commit に追加
- [x] Postman コレクションと Newman による、デプロイ後のスモークテスト
- [x] コスト: 予算のアラート（実績と予測）、コスト配分タグ
- [x] コスト: dev の夜間停止（EventBridge Scheduler）
- [x] 画面のレスポンシブ対応（スマホから出題・回答・結果まで操作できる）

**デモできること**: 公開 URL で動くアプリ、PR マージからデプロイまでの自動化、スマホからの回答

---

## Phase 3: パスキー認証とロール分離 ✅ 完了

**ゴール: 本物の認証でユーザーと管理者を分離する**

先に Cognito（マネージド）で一通り動かし、その後、自前の実装に差し替える。
差し替えで作り直すのはログインの画面と認証の実装だけに留める。そのため、利用者の ID を Cognito の `sub` にせず、外部の ID と対応付けて持つ。

- [x] ADR: Cognito で作る構成と、自前実装への差し替えに備えた設計（[ADR-0016](adr/0016-authenticate-with-cognito-managed-login.md)）
- [x] Cognito のユーザーとテナントの対応付け: User Pool は 1 つ。所属とロールは Cognito の Group ではなくアプリのデータで持つ
- [x] Cognito User Pool（Essentials、パスワード + パスキー、Managed Login）
- [x] フロント: Managed Login への遷移とコールバック、トークンを `HttpOnly` の Cookie に置くセッション、proxy が `Authorization` を付ける
- [x] バックエンド: JWT 検証、初回の要求での利用者の作成、**テナント境界の認可**
- [x] 管理者・一般ユーザーの招待フロー（リンクを画面に出して渡す。有効期限 7 日、トークンはハッシュだけを持つ）
- [x] 管理画面のルートガード: 管理者でなければ、入口で案内を出す。判定はバックエンドのまま
- [x] スタブ認証の撤去、dev のアクセス制限の見直し（ベーシック認証を外す）
- [x] 権限まわりの E2E テスト（ログイン・招待の受け入れ・ロールによる出し分け）。Playwright を PR の CI で流す
- [x] コスト: ALB をやめ、API Gateway（HTTP API）から VPC リンクで quiz-service に届ける。JWT はアプリだけで検証し、秘密のヘッダはやめる（[ADR-0019](adr/0019-expose-api-through-api-gateway-http-api.md)）
- [x] ADR: パスキーを自前で実装するときの設計（webauthn4j、チャレンジとクレデンシャルの置き場所、セッション、復旧、移り方）。**いまは差し替えず、Cognito を使い続ける**（[ADR-0027](adr/0027-design-self-hosted-passkeys-and-keep-cognito.md)）
- 自前実装（DEV-120〜122）は保留。ADR-0027 の「見直す条件」に当たったら始める

**デモできること**: パスキーでのログイン、権限によるアクセス制御

---

## Phase 4: 管理機能の作り込み ✅ 完了

**ゴール: 図解つき解説まで含めたクイズ管理**

- [x] 解説エディタ（Markdown）: 原文で持ち、画面で変換する。生の HTML は通さない（[ADR-0018](adr/0018-write-explanations-in-markdown-and-render-on-screen.md)）
- [x] draw.io 連携: 管理画面に embed.diagrams.net を埋め込み、`.drawio` を S3 に保存。解説の本文から `figure:` の ID で指す（[ADR-0020](adr/0020-reference-figures-from-explanations-and-add-images-and-pdfs.md)）
- [x] 解説図の置き場所と配信: 非公開の S3 に置き、API が出す CloudFront の署名付き URL で配る（[ADR-0017](adr/0017-deliver-figures-with-cloudfront-signed-urls.md)）
- [x] ユーザー側の解説表示（図を含む）。図は押すと新しいタブで開き、狭い画面でも拡大して見られる
- [x] 画像（PNG・JPEG）の解説図: ブラウザから S3 へ直接上げ、検査して読み直したものだけを配る。位置情報などのメタデータは残らない
- [x] PDF の資料: 解説の中に 1 ページ目の画像を出し、押すとブラウザの PDF ビューアで新しいタブに開く。本体は読み直さず、そのまま置く（[ADR-0021](adr/0021-render-first-page-of-pdfs-as-images.md)）
- [x] カテゴリ / 難易度の管理 UI、並び順、下書き / 公開の状態管理。並び順は上下のボタンで変え、カテゴリ一覧にクイズの数（全体と公開）を出す
- [x] クイズの一括インポート（CSV / JSON）。全か無かで取り込み、取り込めない行はファイルの行番号で示す
- [x] ユーザー側: 回答履歴、カテゴリ別の正答率。正答率は、いま出題できるクイズへの最新の回答で数える
- [x] テナント内のランキング。参加を選んだ人だけが、決めた名前で載る。期間内に正解したクイズの数で並べる

**デモできること**: 図解つきの解説が表示されるクイズ

---

## Phase 5: イベント駆動と Slack 通知 ✅ 完了

**ゴール: 疎結合な非同期設計とサービス分割の実証**

- [x] ドメインイベントの設計: 1 回の操作で 1 つ（QuizCreated / QuizUpdated / QuizPublished / QuizUnpublished / QuizzesImported）。正解と解説は載せない。
  Outbox に書いてコミットの直後に送り、Aurora の自動一時停止を妨げないよう定期的には読まない（[ADR-0022](adr/0022-publish-quiz-events-through-outbox-and-notify-slack-per-tenant.md)）
- [x] EventBridge カスタムバス + ルール、失敗時の DLQ（SQS）
- [x] `notification-service` を Lambda（Kotlin）で実装（EventBridge ターゲット）、Slack Incoming Webhook に Block Kit で通知
- [x] 通知先の Slack はテナントごと。管理者が Webhook を設定する画面と API（URL は SSM Parameter Store に置き、画面には出さない）
- [x] Outbox パターンによる送信保証、冪等性の担保（受け手がイベントの ID の重複を DynamoDB で捨てる）
- [x] `answer-service` を物理分割するかの判断: **分けない。** 費用が予算を超え、独立したデプロイとスケールにいまの規模では使い道がない。
  分けたくなる条件を決めておき、境界は構造のテストで守る（[ADR-0023](adr/0023-keep-answer-as-module-in-quiz-service.md)）
- [x] ADR: 同期の呼び出しと非同期のイベントの使い分け。モジュール間は同期のまま、イベントはサービスの外へ出すものに限る。
  分けるときは、利用者を待たせて正しさが要るもの（出題・採点）は同期、集計の材料はイベントで写しを持つ（ADR-0023）

**デモできること**: クイズ更新時の Slack 通知、複数サービス構成

---

## Phase 6: 品質と運用

**ゴール: 「どう運用するか」を説明できる状態**

- [x] 監視: CloudWatch ダッシュボード、アラーム、構造化ログ、OpenTelemetry（分散トレース。[ADR-0026](adr/0026-trace-requests-with-micrometer-and-x-ray.md)）
- [x] E2E テスト（Playwright）を、権限まわり（Phase 3 で CI に組み込み済み）から出題・回答や管理の操作に広げる
- [x] 負荷試験（k6）と、チューニング前後の計測結果の記録（[負荷試験](load-test.md)）
- [x] セキュリティ: 依存脆弱性スキャン（Trivy、Dependabot）、OWASP 観点のレビュー（[セキュリティレビュー](security-review.md)）
- [x] データ整合性チェック（選択肢の数が決まりのとおりか、正解があるかなど）。決まった時刻のバッチではなく、利用があった日に 1 回流す（Aurora を起こさないため）
- [x] Runbook / 障害対応手順、バックアップとリストアの実地確認
- [x] prod 環境構築とリリース手順の確立（[開発ガイドライン「prod」](development-guidelines.md#prod)、[リリース](development-guidelines.md#リリース)、[戻す手順](runbook.md#prod-のリリースを戻す)）

**デモできること**: 監視ダッシュボード、自動テスト、運用ドキュメント

---

## Phase 7: 公開

**ゴール: 初見の第三者が 3 分でアーキテクチャと設計意図を把握できる状態**

- [x] README: 概要 / 画面 / アーキテクチャ図（Mermaid）/ 技術選定の記録 / 設計上の工夫
- [x] README: デモ URL（prod の URL と、デモ用アカウント）
- [x] アーキテクチャ図（C4 の Context / Container）を draw.io で作成（`docs/architecture/`）
- [x] デモ用アカウントの用意（`demo@example.com`。デモのテナントの一般ユーザー）
- [x] テナントの公開設定（`public`）と、公開テナントを見つけて招待なしで参加する導線（[ADR-0025](adr/0025-let-signed-in-users-join-public-tenants.md)。時期を決めていなかったものから移した）
- [x] ADR インデックスの整備（テーマ別の索引と、置き換えの関係）
- [x] ログインした人が、自分のテナントを作って管理の画面を試せる（[ADR-0028](adr/0028-let-signed-in-users-create-their-own-tenant.md)）
- [x] 見に来た人が、ログインの画面を通さずにデモを試せる（[ADR-0029](adr/0029-let-visitors-sign-in-as-shared-demo-account-without-login-screen.md)）
- [x] 公式の技術ニュースから、AI がクイズの下書きを毎日作り、管理者が確かめて公開する（[ADR-0031](adr/0031-draft-quizzes-from-official-tech-news-with-bedrock.md)）
- [x] prod の公開前の点検と公開（[Runbook](runbook.md#prod-の公開前の点検)）
- [x] コストの最終調整: dev は使われなくなったら止め、画面から起こす。prod は 0.25 vCPU にし、Aurora を 15 分で一時停止させる（[コスト方針](development-guidelines.md#8-コスト方針)）

---

## Phase 8: モバイル展開 ✅ 完了

**ゴール: 自分の端末（iPhone / Android）に入れて、同じ API でクイズとクイズ管理を使える**

- [x] ADR: 作り方、ログイン、パスキー、API の呼び方、解説の表示、配り方（[ADR-0032](adr/0032-build-mobile-app-with-expo-and-sign-in-through-system-browser.md)、[ADR-0037](adr/0037-build-quiz-admin-screens-in-mobile-app.md)）
- [x] React Native (Expo) によるアプリ（ログイン、出題と回答、解説・図解、テンポモード、履歴と再開、接続先 dev/prod 切替と dev 起動、管理者のクイズ作成・編集・公開）
- [x] パスキー: システムのブラウザで開く Managed Login の中で、web で登録したものを使う。OS のパスキーの API は、RP ID が Cognito のドメインのため使えないため採用しない（ADR-0032）
- [x] API は既存をそのまま利用し、アプリ用のクライアントのトークンで直接呼ぶ
- [x] 配り方: **ストアには公開せず、シミュレータ、Expo Go、自分の端末（iPhone は無料の Apple ID で署名・`device:ios`、Android は EAS で APK）への配布に留める**（DEV-177、DEV-210、DEV-246）。見に来た第三者には web を案内する。予算（月 30 ドル）に収めることと審査要件（Google Play のクローズドテスト・App Store のアカウント削除機能要件）を理由に見送り、公開が必要になった時点で費用と手続きを再確認して判断する（ADR-0032）

**デモできること**: iPhone / Android 実機でログインして解く、解説を見る、クイズを管理する

> 補足: 端末にクイズを保存してオフラインや 2 回目以降の起動を高速化する拡張（`DEV-234`）は、Phase 8 完了後の独立した機能拡張として扱う。

---

## 時期を決めていないもの

Phase から外し、着手する時期をまだ決めていないもの。着手するときに、改めていずれかの Phase に入れる。

いまはない。

---

## 設計上のトレードオフ

意図的に選ばなかった選択肢と、その理由。

| 論点 | 採用した方針 | 見送った選択肢とその理由 |
| --- | --- | --- |
| テナントの分離方式 | 単一スキーマ + `tenant_id` + RLS | DB 分離・スキーマ分離。テナント数に比例して運用コストが増え、Aurora 1 台・min 0 ACU の方針と両立しない。代償として絞り込み漏れが情報漏洩に直結するため、RLS で二重化する |
| サービス分割の時期 | 単一サービスで開始し、DB スキーマとイベントで境界だけ先に引く | 初期からの細分割。ドメイン境界が固まる前に分割線を引くと、サービスをまたぐ変更が常態化する |
| コンテナオーケストレーション | ECS Fargate | EKS。本アプリの規模に対して運用コストが見合わない |
| DB のコスト設計 | Aurora Serverless v2 を min 0 ACU で自動一時停止 | 常時起動。アクセスのない時間帯の課金が支配的になるため。代償として復帰に約 15 秒かかるので、dev に限定し、prod では min 0.5 ACU を検討する |
| 接続プール | dev では RDS Proxy を使わず HikariCP を `minimum-idle: 0` にする | RDS Proxy 常用。接続が維持され続けると 0 ACU への一時停止が発動しない |
| マイグレーションの実行 | デプロイのたびに、サービスを入れ替える前に単発のタスクで流す。アプリには読み書きの権限だけを渡す | アプリの起動時に流す。アプリがスキーマ所有者の権限を持ち続け、行レベルセキュリティを外せてしまう。タスクが複数あると、それぞれが流そうとする |
| デプロイ | CI がタスク定義のリビジョンを登録してサービスを入れ替え、Terraform はタスク定義の形だけを持つ。CI のロールは OIDC で引き受け、ECR と ECS の更新に絞る | CI から `terraform apply`。ロールが state にあるすべてのリソースを扱える必要があり、実質的に管理者になる |
| DB の認証 | IAM 認証。アプリとマイグレーションはパスワードを持たず、タスクロールに接続の権限を与える | Secrets Manager のパスワード。設定する SQL に平文が入り、state に残さない工夫も要る |
| 通知基盤 | EventBridge + Lambda | 常駐コンテナでのポーリング。イベント頻度が低く、常時起動のコストに見合わない |
| 認証 | Cognito のパスキー機能 | 自前の WebAuthn 実装。実装・保守コストが本筋のドメイン実装を圧迫する。比較検討は ADR に残す |
| ECS のタスクの出口 | パブリックサブネットに置き、タスクのパブリック IP から直接出る。受信は SecurityGroup で API Gateway の VPC リンク経由に限る | NAT Gateway と VPC Endpoint。どちらもタスクを止めても課金が続き、月 40〜80 ドルかかる。NAT インスタンスは安いが、更新と障害時の切り替えを自分で持つことになる |
| API の入口 | API Gateway（HTTP API）から VPC リンクで、Cloud Map に登録したタスクへ直接届ける。トークンはアプリだけで検証する | ALB。使っていなくても、パブリック IPv4 を含めて月に約 25 ドルかかる。REST API は、VPC リンクの先にロードバランサーを要する。入口でも JWT を検証すると、検証が 2 か所に分かれ、ローカルと経路が変わる |

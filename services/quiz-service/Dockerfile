# syntax=docker/dockerfile:1
#
# quiz-service のコンテナイメージ。ビルドコンテキストはリポジトリのルート。
#   docker build -f services/quiz-service/Dockerfile .
#
# ローカル（docker compose）と、Phase 2 の ECS で同じイメージを使う。環境の違いは環境変数で渡す。

# --- ビルド ------------------------------------------------------------------
# Java のメジャーバージョンは .mise.toml と揃える
FROM eclipse-temurin:21-jdk-noble AS build
WORKDIR /workspace

# Gradle の本体と依存は、キャッシュのマウントではなくレイヤーに置く（DEV-87）。
# CI はレイヤーを GitHub Actions のキャッシュに持ち越すが、マウントの中身は持ち越さない。
# マウントに置くと、ソースを変えるたびに Gradle の本体から取り直すことになる
ENV GRADLE_USER_HOME=/gradle

# 依存の取得をソースのコピーより先に行う。ソースだけを変えたときに、依存のレイヤーを使い回せる
COPY gradlew settings.gradle.kts build.gradle.kts ./
COPY gradle gradle
COPY libs/quiz-events/build.gradle.kts libs/quiz-events/
COPY services/quiz-service/build.gradle.kts services/quiz-service/
# settings.gradle.kts が読むプロジェクトは、ディレクトリが無いと Gradle が止まる。使わないが、ビルドの定義だけを置く
COPY services/notification-service/build.gradle.kts services/notification-service/
COPY services/news-quiz-drafter/build.gradle.kts services/news-quiz-drafter/
RUN ./gradlew :libs:quiz-events:downloadDependencies :services:quiz-service:downloadDependencies --no-daemon --quiet

# 共有するイベントの型（ADR-0022）。quiz-service の jar に入る
COPY libs/quiz-events/src libs/quiz-events/src
COPY services/quiz-service/src services/quiz-service/src
# テストは CI で回している。イメージのビルドでは Docker を使う Testcontainers も動かせない。
# --offline で、先に取った依存だけで足りることを確かめる。足りなければここで落ちる（downloadDependencies の一覧に足す）
RUN ./gradlew :services:quiz-service:bootJar --no-daemon --quiet --offline

# 依存・ローダー・アプリケーションを層に分けて取り出す。
# アプリケーションのコードだけを変えたとき、依存の層（大きい）を送り直さずに済む
RUN java -Djarmode=tools -jar services/quiz-service/build/libs/quiz-service.jar \
    extract --layers --launcher --destination extracted

# --- 実行 --------------------------------------------------------------------
FROM eclipse-temurin:21-jre-noble

# Ubuntu のセキュリティの更新を入れる（DEV-228。web の DEV-132 と同じ）。公式イメージは、修正が出てから作り直されるまでに間があり、
# その間も、CI の脆弱性の検査を通す。
# PDF の 1 ページ目を画像にするとき（ADR-0021）、埋め込まれていない日本語のフォントの代わりに使う。
# 無いと、その文字が描かれない。小さい IPAex ゴシック（約 4 MB）だけを入れる
# この層はビルドのキャッシュから使い回され、OS の修正が出ても入らないことがある（DEV-249）。
# CI とデプロイは、今日の日付を渡して 1 日に 1 回は取り直す。渡さなければ、今までどおりキャッシュを使う
ARG OS_UPDATES_DATE=unset
# 配布サーバーに一時的につながらないと、イメージが作れず CI が落ちる。取り直す回数を増やす（DEV-250）
RUN echo "OS updates: ${OS_UPDATES_DATE}" \
    && echo 'Acquire::Retries "5";' > /etc/apt/apt.conf.d/80-retries \
    && apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && apt-get install -y --no-install-recommends fonts-ipaexfont-gothic \
    && rm -rf /var/lib/apt/lists/*

# root で動かさない
RUN groupadd --system app && useradd --system --gid app --no-create-home app
WORKDIR /app

# 変わりにくい順に重ねる
COPY --from=build /workspace/extracted/dependencies/ ./
COPY --from=build /workspace/extracted/spring-boot-loader/ ./
COPY --from=build /workspace/extracted/snapshot-dependencies/ ./
COPY --from=build /workspace/extracted/application/ ./

USER app
EXPOSE 8080
# コンテナのメモリ上限に合わせてヒープを決める。既定（物理メモリの 1/4）では小さすぎる
ENV JAVA_TOOL_OPTIONS="-XX:MaxRAMPercentage=75"
ENTRYPOINT ["java", "org.springframework.boot.loader.launch.JarLauncher"]

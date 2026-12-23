import type { QueryClient } from "@tanstack/react-query";
import { File, Paths } from "expo-file-system";
import type { Environment } from "@/lib/environments";
import { parseStored, serializeStored, type StoredQuery, storedKeyOf } from "@/lib/stored-queries";

/**
 * 一覧を端末に置き、アプリを開いたときに戻す（DEV-234。何を置くかは `stored-queries.ts`）。
 *
 * - 置き場所は、OS が空きの足りないときに消せるキャッシュのディレクトリにする。消えても、最初の一覧を待つだけ
 * - **つなぐ先（dev / prod）ごとに 1 つのファイル**にする。ログインの状態と同じく、別の環境の応答を出さない（DEV-208）
 * - 読み書きできなくても、置かなかったことにする。画面は今どおり API から読む
 */

/** 読み込みが続けて終わったときに、まとめて 1 回書く */
const WRITE_DELAY_MS = 500;

/** つなぐ先ごとに、消すたびに増やす。消したあとに、それより前から待っていた書き込みで書き戻さない */
const generations = new Map<Environment["name"], number>();

function fileOf(environment: Environment): File {
  return new File(Paths.cache, `queries.${environment.name}.json`);
}

/**
 * 置いた一覧を [client] に戻す。画面を描く前に呼ぶ（同期で読むので、最初の描画から一覧が出る）。
 * 読んだ時刻も戻すため、画面を開くと古い扱いになり、裏で読み直す
 */
export function restoreQueries(client: QueryClient, environment: Environment, user: string): void {
  try {
    const file = fileOf(environment);
    if (!file.exists) return;
    for (const query of parseStored(file.textSync(), user, Date.now())) {
      client.setQueryData([query.key], query.data, { updatedAt: query.updatedAt });
    }
  } catch {
    // 戻せなくても、API から読むだけ
  }
}

/** 置く一覧を読み終えるたびに、端末に書く。止めるための関数を返す */
export function keepQueries(client: QueryClient, environment: Environment, user: string): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const generation = generations.get(environment.name) ?? 0;
  const write = () => {
    timer = undefined;
    // ログアウトして消したあと、画面を作り直す前に書かない
    if ((generations.get(environment.name) ?? 0) !== generation) return;
    const queries = client
      .getQueryCache()
      .getAll()
      .flatMap<StoredQuery>((query) => {
        const key = storedKeyOf(query.queryKey);
        // 読み直しに失敗しても、前に読めた分は置き続ける
        return key && query.state.data !== undefined
          ? [{ key, data: query.state.data, updatedAt: query.state.dataUpdatedAt }]
          : [];
      });
    try {
      const file = fileOf(environment);
      if (!file.exists) file.create();
      file.writeSync(serializeStored(user, queries));
    } catch {
      // 書けなくても、次に開いたときに待つだけ
    }
  };
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success" || !storedKeyOf(event.query.queryKey)) return;
    timer ??= setTimeout(write, WRITE_DELAY_MS);
  });
  return () => {
    unsubscribe();
    clearTimeout(timer);
  };
}

/** ログアウトしたとき（ログインし直してもらうときも）に消す。次にログインする人に、前の人の一覧を出さない */
export function forgetQueries(environment: Environment): void {
  generations.set(environment.name, (generations.get(environment.name) ?? 0) + 1);
  try {
    const file = fileOf(environment);
    if (file.exists) file.delete();
  } catch {
    // 消せなくても、別の利用者には読ませない（`parseStored` が利用者を確かめる）
  }
}

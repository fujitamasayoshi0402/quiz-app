/**
 * API Gateway の JWT オーソライザーが検証した sub が、許可一覧にあるかを確かめる（DEV-229）。
 */
export function isAllowedSub(event, allowedSubsEnv) {
  const sub = event?.requestContext?.authorizer?.jwt?.claims?.sub;
  if (typeof sub !== "string" || sub.length === 0) return false;
  const allowed = (allowedSubsEnv ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  return allowed.includes(sub);
}

/**
 * 許可した利用者なら Step Functions を同期実行し、許可していなければ 403 を返す。
 */
export async function handleWake(event, { allowedSubs, startSync }) {
  if (!isAllowedSub(event, allowedSubs)) {
    return {
      statusCode: 403,
      headers: { "content-type": "application/problem+json" },
      body: JSON.stringify({
        type: "about:blank",
        title: "サーバーを起動できません",
        status: 403,
        detail: "このアカウントではサーバーを起動できません",
      }),
    };
  }

  const result = await startSync();
  if (result?.status !== "SUCCEEDED") {
    return {
      statusCode: 500,
      headers: { "content-type": "application/problem+json" },
      body: JSON.stringify({
        type: "about:blank",
        title: "サーバーを起動できませんでした",
        status: 500,
        detail: "起動の手順を実行できませんでした",
      }),
    };
  }

  return {
    statusCode: 200,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ executionArn: result.executionArn, status: result.status }),
  };
}

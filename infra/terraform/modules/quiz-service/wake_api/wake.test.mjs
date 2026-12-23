import assert from "node:assert/strict";
import test from "node:test";
import { handleWake, isAllowedSub } from "./wake.mjs";

function eventWithSub(sub) {
  return {
    requestContext: {
      authorizer: {
        jwt: {
          claims: sub === undefined ? {} : { sub },
        },
      },
    },
  };
}

test("許可一覧にある sub なら Step Functions を呼び 200 を返す", async () => {
  let called = 0;
  const response = await handleWake(eventWithSub("sub-1"), {
    allowedSubs: "sub-1,sub-2",
    startSync: async () => {
      called += 1;
      return { executionArn: "arn:aws:states:example", status: "SUCCEEDED" };
    },
  });

  assert.equal(called, 1);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), {
    executionArn: "arn:aws:states:example",
    status: "SUCCEEDED",
  });
});

test("許可一覧にない sub や空の sub は Step Functions を呼ばず 403 を返す", async () => {
  let called = 0;
  const startSync = async () => {
    called += 1;
    return { executionArn: "arn", status: "SUCCEEDED" };
  };

  for (const event of [eventWithSub("other"), eventWithSub(""), eventWithSub(undefined), {}]) {
    const response = await handleWake(event, { allowedSubs: "sub-1", startSync });
    assert.equal(response.statusCode, 403);
    assert.equal(response.headers["content-type"], "application/problem+json");
  }
  assert.equal(called, 0);
});

test("許可一覧が空なら誰も起こせない", () => {
  assert.equal(isAllowedSub(eventWithSub("sub-1"), ""), false);
  assert.equal(isAllowedSub(eventWithSub("sub-1"), undefined), false);
});

test("Step Functions が SUCCEEDED 以外で終わったら 500 を返す", async () => {
  const response = await handleWake(eventWithSub("sub-1"), {
    allowedSubs: "sub-1",
    startSync: async () => ({ executionArn: "arn", status: "FAILED" }),
  });
  assert.equal(response.statusCode, 500);
});

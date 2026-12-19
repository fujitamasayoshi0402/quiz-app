import { expect, test } from "@playwright/test";
import { runSql } from "../support/database";
import { storageStateOf, tenant, users } from "../support/users";

/**
 * 公開テナントに、招待なしで参加する（DEV-130、ADR-0025）。
 * 管理者が設定の画面で公開し、どこにも所属していない人が一覧から見つけて参加する。
 * 参加した人は、ヘッダのメニューから退会でき、一覧からまた参加できる（DEV-157、ADR-0030）。最後の管理者は退会できない。
 *
 * 未所属の人は、ほかのテスト（roles）で「所属がない」ことを確かめている。終わったら所属を外し、テナントを非公開に戻す
 */
test.afterAll(() => {
  runSql(`
    UPDATE core.tenants SET visibility = 'private' WHERE slug = '${tenant.slug}';
    UPDATE core.tenant_members m SET deleted_at = now()
    FROM core.users u, core.tenants t
    WHERE m.user_id = u.id AND m.tenant_id = t.id AND t.slug = '${tenant.slug}' AND m.deleted_at IS NULL
      AND lower(u.email) = '${users.outsider}';
  `);
});

test("管理者が公開したテナントに、未所属の人が一覧から参加し、退会できる", async ({
  browser,
}) => {
  const admin = await (await browser.newContext({ storageState: storageStateOf("admin") })).newPage();
  const outsider = await (await browser.newContext({ storageState: storageStateOf("outsider") })).newPage();

  await test.step("非公開のうちは、一覧に出ない", async () => {
    await outsider.goto("/");
    await outsider.getByRole("link", { name: "公開されているテナントを探す" }).click();
    await expect(outsider).toHaveURL(/\/tenants$/);
    await expect(outsider.getByRole("heading", { name: "公開されているテナント" })).toBeVisible();
    await expect(outsider.getByText(tenant.name, { exact: true })).toHaveCount(0);
  });

  await test.step("管理者が公開する", async () => {
    await admin.goto(`/t/${tenant.slug}/admin/settings`);
    await admin.getByRole("button", { name: "公開する" }).click();
    await admin.getByRole("alertdialog").getByRole("button", { name: "公開する" }).click();
    await expect(admin.getByText("公開", { exact: true })).toBeVisible();
  });

  await test.step("一覧に出て、参加すると一般ユーザーとしてテナントに入る", async () => {
    await outsider.reload();
    await outsider.getByRole("button", { name: `${tenant.name} に参加する` }).click();
    await expect(outsider).toHaveURL(new RegExp(`/t/${tenant.slug}/play$`));
    await expect(outsider.getByRole("heading", { name: "クイズを選ぶ" })).toBeVisible();
    await expect(outsider.getByRole("link", { name: "管理", exact: true })).toHaveCount(0);
  });

  await test.step("一覧では参加済みになる", async () => {
    await outsider.goto("/tenants");
    await expect(outsider.getByText("参加済み")).toBeVisible();
    await expect(outsider.getByRole("button", { name: `${tenant.name} に参加する` })).toHaveCount(0);
  });

  await test.step("最後の管理者は、退会を押しても理由が出て退会できない", async () => {
    await admin.goto(`/t/${tenant.slug}/play`);
    await admin.getByRole("button", { name: tenant.name }).click();
    await admin.getByRole("menuitem", { name: "このテナントから退会する" }).click();
    const dialog = admin.getByRole("alertdialog");
    await dialog.getByRole("button", { name: "退会する" }).click();
    await expect(dialog.getByText("最後の管理者は退会できません", { exact: false })).toBeVisible();
    await dialog.getByRole("button", { name: "やめる" }).click();
    await expect(admin).toHaveURL(new RegExp(`/t/${tenant.slug}/play$`));
  });

  await test.step("参加した人は、履歴が消えることを確かめてから退会し、所属のない画面に戻る", async () => {
    await outsider.goto(`/t/${tenant.slug}/play`);
    await outsider.getByRole("button", { name: tenant.name }).click();
    await outsider.getByRole("menuitem", { name: "このテナントから退会する" }).click();
    const dialog = outsider.getByRole("alertdialog");
    await expect(dialog.getByText("回答の履歴と、ランキングへの参加が消えます", { exact: false })).toBeVisible();
    await dialog.getByRole("button", { name: "退会する" }).click();
    await expect(outsider).toHaveURL(/\/$/);
    await expect(outsider.getByText("所属しているテナントがありません")).toBeVisible();
  });

  await test.step("一覧からまた参加でき、管理者がメンバー一覧から外せる", async () => {
    await outsider.getByRole("link", { name: "公開されているテナントを探す" }).click();
    await outsider.getByRole("button", { name: `${tenant.name} に参加する` }).click();
    await expect(outsider).toHaveURL(new RegExp(`/t/${tenant.slug}/play$`));

    await admin.goto(`/t/${tenant.slug}/admin/invitations`);
    await expect(admin.getByText(users.outsider)).toBeVisible();
    await admin.getByRole("row", { name: new RegExp(users.outsider) }).getByRole("button", { name: "外す" }).click();
    const dialog = admin.getByRole("alertdialog");
    await expect(dialog).toContainText("回答の履歴とランキングへの参加も消えます");
    await dialog.getByRole("button", { name: "外す" }).click();
    await expect(dialog).toBeHidden();
    await expect(admin.getByText(users.outsider)).toHaveCount(0);

    await outsider.goto("/");
    await expect(outsider.getByText("所属しているテナントがありません")).toBeVisible();
  });
});

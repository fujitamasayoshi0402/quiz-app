"use client";

import { useState } from "react";
import { useViewing } from "@/components/admin/admin-guard";
import { ApiErrorAlert } from "@/components/api-error-alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useListTenantMembers, useRemoveTenantMember } from "@/lib/api/generated/endpoints";
import type { TenantMemberResponse } from "@/lib/api/generated/model";
import { useInvalidateTenant } from "@/lib/admin/invalidate";
import { roleLabel } from "@/lib/auth/roles";

const dateFormat = new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium" });

/**
 * テナントに所属しているメンバーの一覧と除外（DEV-253）。
 *
 * - 見学者には名前やメールアドレスを含む一覧を見せない（ADR-0035）
 * - 自分自身・共有のアカウント・最後の管理者は外せない（バックエンドが 409 を返す）
 */
export function MemberList({ slug }: { slug: string }) {
  const viewing = useViewing();
  const members = useListTenantMembers(slug, { query: { enabled: !viewing } });
  const invalidate = useInvalidateTenant(slug);
  const remove = useRemoveTenantMember({ mutation: { onSuccess: () => invalidate() } });

  return (
    <Card>
      <CardHeader>
        <CardTitle>所属しているメンバー</CardTitle>
        <CardDescription>
          このテナントに参加しているメンバーです。外すと、その人の回答の履歴とランキングへの参加も消えます。
        </CardDescription>
      </CardHeader>
      <CardContent>
        <MemberListBody
          viewing={viewing}
          isPending={members.isPending}
          isError={members.isError}
          error={members.error}
          data={members.data}
          removeError={remove.isError ? remove.error : null}
          removing={remove.isPending}
          onRemove={(userId) => remove.mutate({ slug, userId })}
        />
      </CardContent>
    </Card>
  );
}

function MemberListBody({
  viewing,
  isPending,
  isError,
  error,
  data,
  removeError,
  removing,
  onRemove,
}: {
  viewing: boolean;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  data: TenantMemberResponse[] | undefined;
  removeError: unknown;
  removing: boolean;
  onRemove: (userId: string) => void;
}) {
  if (viewing) {
    return (
      <p className="text-sm text-muted-foreground">
        所属しているメンバーの一覧には名前やメールアドレスが載るため、見学では表示できません。
      </p>
    );
  }
  if (isPending) return <Skeleton className="h-40 w-full" />;
  if (isError) return <ApiErrorAlert error={error} />;
  if (!data || data.length === 0) {
    return <p className="text-sm text-muted-foreground">所属しているメンバーはいません。</p>;
  }

  return (
    <div className="space-y-2">
      {removeError != null && <ApiErrorAlert error={removeError} />}
      <div className="rounded-lg border bg-background">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>メンバー</TableHead>
              <TableHead className="hidden sm:table-cell">ロール</TableHead>
              <TableHead className="hidden sm:table-cell">参加日</TableHead>
              <TableHead className="w-20" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.map((member) => {
              const joined = dateFormat.format(new Date(member.joinedAt));
              return (
                <TableRow key={member.userId}>
                  <TableCell className="max-w-0 sm:max-w-none">
                    <div className="flex items-center gap-2">
                      <p className="truncate font-medium">{member.displayName}</p>
                      {member.me && <Badge variant="secondary">あなた</Badge>}
                    </div>
                    {member.email && <p className="truncate text-xs text-muted-foreground">{member.email}</p>}
                    <p className="text-xs text-muted-foreground sm:hidden">
                      {roleLabel(member.role)}・{joined}
                    </p>
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">{roleLabel(member.role)}</TableCell>
                  <TableCell className="hidden text-sm text-muted-foreground sm:table-cell">{joined}</TableCell>
                  <TableCell className="text-right">
                    {!member.me && (
                      <RemoveMemberDialog
                        member={member}
                        pending={removing}
                        onConfirm={() => onRemove(member.userId)}
                      />
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function RemoveMemberDialog({
  member,
  pending,
  onConfirm,
}: {
  member: TenantMemberResponse;
  pending: boolean;
  onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>
        <Button variant="outline" size="sm" disabled={pending} aria-label={`${member.displayName} を外す`}>
          外す
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>「{member.displayName}」を外しますか？</AlertDialogTitle>
          <AlertDialogDescription>
            このテナントでの回答の履歴とランキングへの参加も消えます。この操作は元に戻せません。公開設定が「公開」の間は、後から本人がもう一度参加できます。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>やめる</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              onConfirm();
              setOpen(false);
            }}
          >
            外す
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

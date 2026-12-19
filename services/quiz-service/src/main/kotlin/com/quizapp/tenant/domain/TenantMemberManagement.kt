package com.quizapp.tenant.domain

import com.quizapp.auth.TenantRole
import java.time.Instant
import java.util.UUID

/** テナントに所属しているメンバー。 */
data class TenantMember(
    val userId: UUID,
    val displayName: String,
    val email: String?,
    val role: TenantRole,
    val joinedAt: Instant,
)

/** 管理者がメンバーを外せない理由 */
enum class TenantMemberRemovalBlock {
    /** 自分自身。自分の退会は一般向けの画面（DELETE /play/membership）から行う */
    SELF,

    /** 最後の管理者。外すと管理者のいないテナントが残る */
    LAST_ADMIN,

    /** パスワードを公開している共有のアカウント（デモ）。外すと見に来たほかの人が使えなくなる */
    SHARED_ACCOUNT,
    ;

    val value: String get() = name.lowercase()
}

/** メンバーを外せるかの判定結果 */
sealed interface MemberRemovalCheck {
    data object Allowed : MemberRemovalCheck
    data object NotFound : MemberRemovalCheck
    data class Blocked(val reason: TenantMemberRemovalBlock) : MemberRemovalCheck
}

/**
 * テナントに所属しているメンバーを調べ、除外できるかを確かめる。
 * `core.tenant_members` と `core.users` は行レベルセキュリティの対象外（ADR-0006）。
 */
interface TenantMemberDirectory {

    /** 所属しているメンバーを、新しく参加した順に返す */
    fun findMembers(tenantId: UUID): List<TenantMember>

    /**
     * 外せるかを確かめる。
     * テナントの行を `FOR UPDATE` で押さえてから判定し、同時操作で最後の管理者が消えないようにする
     */
    fun checkRemoval(tenantId: UUID, targetUserId: UUID, operatorUserId: UUID): MemberRemovalCheck
}

class TenantMemberNotFoundException : RuntimeException("指定されたメンバーは存在しません")

class TenantMemberRemovalNotAllowedException(val reason: TenantMemberRemovalBlock) :
    RuntimeException("メンバーを外せません: $reason")

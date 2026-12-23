package com.quizapp.tenant.usecase

import com.quizapp.auth.TenantMemberships
import com.quizapp.auth.UserContext
import com.quizapp.tenant.TenantContext
import com.quizapp.tenant.TenantTransaction
import com.quizapp.tenant.domain.MemberAnswerHistory
import com.quizapp.tenant.domain.MemberRemovalCheck
import com.quizapp.tenant.domain.TenantLeavings
import com.quizapp.tenant.domain.TenantMember
import com.quizapp.tenant.domain.TenantMemberDirectory
import com.quizapp.tenant.domain.TenantMemberNotFoundException
import com.quizapp.tenant.domain.TenantMemberRemovalNotAllowedException
import org.springframework.stereotype.Service
import java.util.UUID

data class TenantMemberView(val member: TenantMember, val me: Boolean)

/**
 * 管理者がテナントの所属メンバーを一覧し、外す（DEV-253）。管理者だけが触れる（`/api/t/{slug}/admin/...`）。
 *
 * 退会（[TenantLeavingUseCase]）と同じく、外すとそのテナントでの回答の履歴とランキングへの参加も消す。
 */
@Service
class TenantMemberManagementUseCase(
    private val directory: TenantMemberDirectory,
    private val leavings: TenantLeavings,
    private val memberships: TenantMemberships,
    private val answerHistory: MemberAnswerHistory,
    private val tenantTransaction: TenantTransaction,
) {
    fun list(): List<TenantMemberView> = tenantTransaction.execute {
        val tenantId = TenantContext.require()
        val currentUserId = UserContext.require()
        directory.findMembers(tenantId).map { TenantMemberView(it, it.userId == currentUserId) }
    }

    fun remove(targetUserId: UUID) = tenantTransaction.executeWithoutResult {
        val tenantId = TenantContext.require()
        val operatorUserId = UserContext.require()
        when (val check = directory.checkRemoval(tenantId, targetUserId, operatorUserId)) {
            MemberRemovalCheck.NotFound -> throw TenantMemberNotFoundException()

            is MemberRemovalCheck.Blocked -> throw TenantMemberRemovalNotAllowedException(check.reason)

            MemberRemovalCheck.Allowed -> {
                answerHistory.eraseOf(targetUserId)
                leavings.leave(tenantId, targetUserId)
                // メモリに持った所属を消す（ADR-0038）。外した直後から読めないようにする
                memberships.forget(tenantId, targetUserId)
            }
        }
    }
}

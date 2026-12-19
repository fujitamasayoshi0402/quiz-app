package com.quizapp.tenant.controller

import com.quizapp.tenant.usecase.TenantMemberManagementUseCase
import com.quizapp.tenant.usecase.TenantMemberView
import io.swagger.v3.oas.annotations.Operation
import io.swagger.v3.oas.annotations.tags.Tag
import org.springframework.http.HttpStatus
import org.springframework.http.MediaType
import org.springframework.web.bind.annotation.DeleteMapping
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.ResponseStatus
import org.springframework.web.bind.annotation.RestController
import java.time.Instant
import java.util.UUID

/**
 * テナントに所属しているメンバーの一覧と除外（DEV-253）。管理者だけが触れる。
 *
 * 名前とメールアドレスを含むため、見学者には見せない（[com.quizapp.auth.VisibleToViewers] を付けない）。
 */
@RestController
@RequestMapping("/api/t/{slug}/admin/members", produces = [MediaType.APPLICATION_JSON_VALUE])
@Tag(name = "メンバー管理", description = "テナントに所属しているメンバーの一覧と除外")
class TenantAdminMembersController(private val useCase: TenantMemberManagementUseCase) {

    @GetMapping
    @Operation(operationId = "listTenantMembers", summary = "テナントに所属しているメンバーの一覧")
    fun list(): List<TenantMemberResponse> = useCase.list().map(TenantMemberResponse::from)

    @DeleteMapping("/{userId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Operation(
        operationId = "removeTenantMember",
        summary = "テナントからメンバーを外す。そのテナントでの回答の履歴とランキングへの参加も消す",
    )
    fun remove(@PathVariable userId: UUID) = useCase.remove(userId)
}

data class TenantMemberResponse(
    val userId: UUID,
    val displayName: String,
    val email: String?,
    val role: String,
    val joinedAt: Instant,
    val me: Boolean,
) {
    companion object {
        fun from(view: TenantMemberView) = TenantMemberResponse(
            userId = view.member.userId,
            displayName = view.member.displayName,
            email = view.member.email,
            role = view.member.role.name.lowercase(),
            joinedAt = view.member.joinedAt,
            me = view.me,
        )
    }
}

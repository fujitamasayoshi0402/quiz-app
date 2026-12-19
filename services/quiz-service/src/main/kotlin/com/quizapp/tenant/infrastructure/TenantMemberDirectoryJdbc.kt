package com.quizapp.tenant.infrastructure

import com.quizapp.auth.TenantRole
import com.quizapp.tenant.domain.MemberRemovalCheck
import com.quizapp.tenant.domain.TenantMember
import com.quizapp.tenant.domain.TenantMemberDirectory
import com.quizapp.tenant.domain.TenantMemberRemovalBlock
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Component
import java.util.UUID

@Component
class TenantMemberDirectoryJdbc(private val jdbcTemplate: JdbcTemplate) : TenantMemberDirectory {

    override fun findMembers(tenantId: UUID): List<TenantMember> = jdbcTemplate.query(
        """
        SELECT m.user_id, u.display_name, u.email, m.role, m.created_at
        FROM core.tenant_members m
        JOIN core.users u ON u.id = m.user_id
        WHERE m.tenant_id = ? AND m.deleted_at IS NULL
        ORDER BY m.created_at DESC, m.user_id
        """,
        { rs, _ ->
            TenantMember(
                userId = rs.getObject("user_id", UUID::class.java),
                displayName = rs.getString("display_name"),
                email = rs.getString("email"),
                role = TenantRole.from(rs.getString("role")),
                joinedAt = rs.getTimestamp("created_at").toInstant(),
            )
        },
        tenantId,
    )

    override fun checkRemoval(tenantId: UUID, targetUserId: UUID, operatorUserId: UUID): MemberRemovalCheck {
        jdbcTemplate.query("SELECT id FROM core.tenants WHERE id = ? FOR UPDATE", { _, _ -> }, tenantId)
        return jdbcTemplate.query(
            """
            SELECT u.shared, m.role = 'admin' AND NOT EXISTS (
                SELECT 1 FROM core.tenant_members o
                WHERE o.tenant_id = m.tenant_id AND o.user_id <> m.user_id AND o.role = 'admin' AND o.deleted_at IS NULL
            ) AS last_admin
            FROM core.tenant_members m JOIN core.users u ON u.id = m.user_id
            WHERE m.tenant_id = ? AND m.user_id = ? AND m.deleted_at IS NULL
            """,
            { rs, _ ->
                when {
                    targetUserId == operatorUserId -> MemberRemovalCheck.Blocked(TenantMemberRemovalBlock.SELF)
                    rs.getBoolean("shared") -> MemberRemovalCheck.Blocked(TenantMemberRemovalBlock.SHARED_ACCOUNT)
                    rs.getBoolean("last_admin") -> MemberRemovalCheck.Blocked(TenantMemberRemovalBlock.LAST_ADMIN)
                    else -> MemberRemovalCheck.Allowed
                }
            },
            tenantId,
            targetUserId,
        ).firstOrNull() ?: MemberRemovalCheck.NotFound
    }
}

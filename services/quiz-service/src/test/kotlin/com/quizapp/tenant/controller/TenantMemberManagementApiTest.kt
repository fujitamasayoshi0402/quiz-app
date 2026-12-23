package com.quizapp.tenant.controller

import com.quizapp.quiz.support.TestPostgres
import com.quizapp.support.PlayFixture
import com.quizapp.support.TestAuth
import com.quizapp.support.TestTenant
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.DisplayName
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc
import org.springframework.http.MediaType
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.ResultActionsDsl
import org.springframework.test.web.servlet.delete
import org.springframework.test.web.servlet.get
import org.springframework.test.web.servlet.post
import org.springframework.test.web.servlet.put
import tools.jackson.databind.ObjectMapper
import java.util.UUID

/**
 * 管理者による所属メンバーの一覧と除外（DEV-253）。
 *
 * - 公開テナント・非公開テナントを問わず、管理者は所属しているメンバーを確認して外せる
 * - 外すと、退会（ADR-0030）と同じく、そのテナントでの回答の履歴とランキングへの参加も消える
 * - 自分自身・共有のアカウント・最後の管理者は管理画面から外せない
 */
@SpringBootTest
@AutoConfigureMockMvc
class TenantMemberManagementApiTest {

    companion object {
        @JvmStatic
        @DynamicPropertySource
        fun datasourceProperties(registry: DynamicPropertyRegistry) = TestPostgres.configure(registry)
    }

    @Autowired private lateinit var mockMvc: MockMvc

    @Autowired private lateinit var objectMapper: ObjectMapper

    private lateinit var tenant: TestTenant
    private lateinit var other: TestTenant
    private lateinit var admin: UUID
    private lateinit var target: UUID
    private lateinit var neighbor: UUID
    private val quizOf = mutableMapOf<UUID, UUID>()

    @BeforeEach
    fun setUp() {
        admin = TestAuth.createUser("管理者", "admin-${UUID.randomUUID()}@example.com")
        target = TestAuth.createUser("外される人", "target-${UUID.randomUUID()}@example.com")
        neighbor = TestAuth.createUser("残る人", "neighbor-${UUID.randomUUID()}@example.com")

        tenant = TestTenant.create("メンバー管理テナント").join(admin, "admin")
        TestPostgres.adminJdbcTemplate.update("UPDATE core.tenants SET visibility = 'public' WHERE id = ?", tenant.id)
        other = TestTenant.create("別のテナント").withAdmin()

        listOf(tenant, other).forEach { t ->
            val operator = if (t == tenant) admin else TestAuth.ADMIN
            val fixture = PlayFixture(mockMvc, objectMapper, t.slug, operator)
            val category = fixture.category("AWS")
            quizOf[t.id] = fixture.quiz(category, fixture.difficulty(category, "SAA", 2), "問題")
        }

        tenant.join(neighbor).join(target)
        other.join(target)
    }

    @Test
    @DisplayName("所属メンバーの一覧に、名前・メールアドレス・ロール・自分かどうかの印が返る")
    fun listsMembers() {
        val body = mockMvc.get("/api/t/${tenant.slug}/admin/members") {
            header("Authorization", TestAuth.bearer(admin))
        }.andExpect { status { isOk() } }
            .andReturn().response.contentAsString

        val items = objectMapper.readTree(body)
        assertThat(items.size()).isEqualTo(3)
        val byId = (0 until items.size()).associate {
            UUID.fromString(items[it]["userId"].asString()) to items[it]
        }
        assertThat(byId[admin]?.get("role")?.asString()).isEqualTo("admin")
        assertThat(byId[admin]?.get("me")?.asBoolean()).isTrue()
        assertThat(byId[target]?.get("displayName")?.asString()).isEqualTo("外される人")
        assertThat(byId[target]?.get("role")?.asString()).isEqualTo("member")
        assertThat(byId[target]?.get("me")?.asBoolean()).isFalse()
    }

    @Test
    @DisplayName("管理者がメンバーを外すと所属と履歴が消え、外した直後から出題にアクセスできない")
    fun removesMemberAndErasesHistory() {
        solve(tenant, target)
        participate(tenant, target, "外される人")
        bookmark(tenant, target)
        solve(tenant, neighbor)
        participate(tenant, neighbor, "残る人")
        bookmark(tenant, neighbor)
        solve(other, target)

        // 事前に所属キャッシュ（TenantMemberships）に乗せておく
        mockMvc.get("/api/t/${tenant.slug}/play/categories") {
            header("Authorization", TestAuth.bearer(target))
        }.andExpect { status { isOk() } }

        remove(tenant, admin, target).andExpect { status { isNoContent() } }

        assertThat(myTenants(target)).doesNotContain(tenant.slug).contains(other.slug)
        mockMvc.get("/api/t/${tenant.slug}/play/categories") {
            header("Authorization", TestAuth.bearer(target))
        }.andExpect { status { isNotFound() } }

        assertThat(rows("answer.attempts", tenant, target)).isZero()
        assertThat(rows("answer.answers", tenant, target)).isZero()
        assertThat(rows("answer.ranking_entries", tenant, target)).isZero()
        assertThat(rows("answer.bookmarks", tenant, target)).isZero()
        assertThat(rows("answer.review_schedules", tenant, target)).isZero()
        assertThat(rows("answer.attempts", tenant, neighbor)).isEqualTo(1)
        assertThat(rows("answer.ranking_entries", tenant, neighbor)).isEqualTo(1)
        assertThat(rows("answer.attempts", other, target)).isEqualTo(1)
    }

    @Test
    @DisplayName("公開テナントから外されたあと、再度参加しても前の履歴は戻らない")
    fun removedMemberCanRejoinWithoutHistory() {
        solve(tenant, target)
        remove(tenant, admin, target).andExpect { status { isNoContent() } }

        mockMvc.post("/api/me/public-tenants/${tenant.slug}/join") {
            header("Authorization", TestAuth.bearer(target))
        }.andExpect { status { isOk() } }

        mockMvc.get("/api/t/${tenant.slug}/play/history/attempts") {
            header("Authorization", TestAuth.bearer(target))
        }.andExpect {
            status { isOk() }
            jsonPath("$.items.length()") { value(0) }
        }
    }

    @Test
    @DisplayName("自分自身と共有のアカウントは外せない")
    fun cannotRemoveSelfOrSharedAccount() {
        remove(tenant, admin, admin).andExpect {
            status { isConflict() }
            jsonPath("$.reason") { value("self") }
        }

        val shared = TestAuth.createUser("共有のアカウント")
        TestPostgres.adminJdbcTemplate.update("UPDATE core.users SET shared = true WHERE id = ?", shared)
        tenant.join(shared, "viewer")

        remove(tenant, admin, shared).andExpect {
            status { isConflict() }
            jsonPath("$.reason") { value("shared_account") }
        }
    }

    @Test
    @DisplayName("管理者が 2 人以上いれば、別の管理者を外せる")
    fun canRemoveAnotherAdmin() {
        val anotherAdmin = TestAuth.createUser("2 人目の管理者")
        tenant.join(anotherAdmin, "admin")

        remove(tenant, admin, anotherAdmin).andExpect { status { isNoContent() } }
        assertThat(myTenants(anotherAdmin)).doesNotContain(tenant.slug)
    }

    @Test
    @DisplayName("所属していないユーザーを指定すると 404 で、一般ユーザーは 403 になる")
    fun notFoundAndForbidden() {
        val outsider = TestAuth.createUser("部外者")
        remove(tenant, admin, outsider).andExpect { status { isNotFound() } }

        mockMvc.get("/api/t/${tenant.slug}/admin/members") {
            header("Authorization", TestAuth.bearer(neighbor))
        }.andExpect { status { isForbidden() } }

        remove(tenant, neighbor, target).andExpect { status { isForbidden() } }
    }

    private fun remove(t: TestTenant, operator: UUID, targetUserId: UUID): ResultActionsDsl =
        mockMvc.delete("/api/t/${t.slug}/admin/members/$targetUserId") {
            header("Authorization", TestAuth.bearer(operator))
        }

    private fun myTenants(userId: UUID): List<String> {
        val body = mockMvc.get("/api/me/tenants") { header("Authorization", TestAuth.bearer(userId)) }
            .andExpect { status { isOk() } }
            .andReturn().response.contentAsString
        val tenants = objectMapper.readTree(body)
        return (0 until tenants.size()).map { tenants[it]["slug"].asString() }
    }

    private fun solve(t: TestTenant, userId: UUID) {
        val attempt = mockMvc.post("/api/t/${t.slug}/play/attempts") {
            contentType = MediaType.APPLICATION_JSON
            content = """{"scope":"all"}"""
            header("Authorization", TestAuth.bearer(userId))
        }.andExpect { status { isCreated() } }.andReturn().response.contentAsString.let(objectMapper::readTree)
        val attemptId = attempt["id"].asString()
        val quiz = attempt["quizzes"][0]
        mockMvc.post("/api/t/${t.slug}/play/attempts/$attemptId/answers") {
            contentType = MediaType.APPLICATION_JSON
            content = """{"quizId":"${quiz["id"].asString()}","choiceId":"${quiz["choices"][0]["id"].asString()}"}"""
            header("Authorization", TestAuth.bearer(userId))
        }.andExpect { status { isOk() } }
        mockMvc.post("/api/t/${t.slug}/play/attempts/$attemptId/complete") {
            header("Authorization", TestAuth.bearer(userId))
        }.andExpect { status { isOk() } }
    }

    private fun participate(t: TestTenant, userId: UUID, name: String) {
        mockMvc.put("/api/t/${t.slug}/play/ranking/participation") {
            contentType = MediaType.APPLICATION_JSON
            content = objectMapper.writeValueAsString(mapOf("name" to name))
            header("Authorization", TestAuth.bearer(userId))
        }.andExpect { status { isOk() } }
    }

    private fun bookmark(t: TestTenant, userId: UUID) {
        mockMvc.put("/api/t/${t.slug}/play/bookmarks/${quizOf.getValue(t.id)}") {
            header("Authorization", TestAuth.bearer(userId))
        }.andExpect { status { isNoContent() } }
    }

    private fun rows(table: String, t: TestTenant, userId: UUID): Int = TestPostgres.adminJdbcTemplate.queryForObject(
        "SELECT count(*) FROM $table WHERE tenant_id = ? AND user_id = ?",
        Int::class.java,
        t.id,
        userId,
    )!!
}

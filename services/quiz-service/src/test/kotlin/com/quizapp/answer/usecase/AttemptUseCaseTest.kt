package com.quizapp.answer.usecase

import com.quizapp.answer.domain.AttemptRepository
import com.quizapp.answer.domain.AttemptStatus
import com.quizapp.answer.domain.QuizCatalog
import com.quizapp.auth.CurrentUser
import com.quizapp.auth.UserContext
import com.quizapp.quiz.domain.DeliveredQuiz
import com.quizapp.quiz.domain.DeliveryCriteria
import com.quizapp.support.MutableClock
import com.quizapp.support.fake.FakeQuizCatalog
import com.quizapp.support.fake.InMemoryAttemptRepository
import com.quizapp.support.fake.InMemoryReviewScheduleRepository
import com.quizapp.support.fake.fakeTenantTransaction
import com.quizapp.tenant.TenantContext
import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.DisplayName
import org.junit.jupiter.api.Nested
import org.junit.jupiter.api.Test
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.util.UUID

/**
 * 挑戦の開始・回答・完了の単体テスト。
 *
 * 採点と挑戦の状態遷移はここに閉じている。DB を外して、分岐を 1 つずつ確かめる。
 * テナントの分離と、同じクイズへの二重回答の拒否は DB の責務なので API テストが見る。
 */
class AttemptUseCaseTest {

    private val repository = InMemoryAttemptRepository()
    private val catalog = FakeQuizCatalog()
    private val reviews =
        ReviewUseCase(InMemoryReviewScheduleRepository(), catalog, Clock.systemUTC(), fakeTenantTransaction())
    private val useCase = useCaseOn(repository)

    private fun useCaseOn(repository: AttemptRepository) = AttemptUseCase(
        repository,
        catalog,
        reviews,
        fakeTenantTransaction(),
        AttemptMemory.disabled(),
        Clock.systemUTC(),
    )

    private val user = UUID.randomUUID()

    @BeforeEach
    fun setUp() {
        TenantContext.set(UUID.randomUUID())
        UserContext.set(CurrentUser(user))
    }

    @AfterEach
    fun tearDown() {
        // スレッドに残すと、同じスレッドで動く次のテストが前の利用者を引き継ぐ
        TenantContext.clear()
        UserContext.clear()
    }

    private fun startWith(count: Int): Pair<AttemptView, List<DeliveredQuiz>> {
        val quizzes = (1..count).map { catalog.add("問題 $it") }
        return useCase.start(DeliveryCriteria(), discardInProgress = false) to quizzes
    }

    private fun DeliveredQuiz.correct() = choices.first().id

    private fun DeliveredQuiz.wrong() = choices.last().id

    @Nested
    @DisplayName("開始")
    inner class Start {
        @Test
        @DisplayName("出題リストを持つ挑戦が始まる")
        fun startsWithQuizzes() {
            val (attempt, quizzes) = startWith(3)

            assertThat(attempt.status).isEqualTo("in_progress")
            assertThat(attempt.quizzes.map { it.id }).containsExactlyElementsOf(quizzes.map { it.id })
            assertThat(attempt.answeredQuizIds).isEmpty()
        }

        @Test
        @DisplayName("出題できるクイズが無ければ始めない")
        fun noQuiz() {
            assertThatThrownBy { useCase.start(DeliveryCriteria(), discardInProgress = false) }
                .isInstanceOf(NoQuizAvailableException::class.java)
        }

        @Test
        @DisplayName("中断中の挑戦があれば、黙って破棄せず件数を添えて止める")
        fun refusesWhileInProgress() {
            val (attempt, quizzes) = startWith(3)
            useCase.answer(attempt.id, quizzes[0].id, quizzes[0].correct())

            assertThatThrownBy { useCase.start(DeliveryCriteria(), discardInProgress = false) }
                .isInstanceOfSatisfying(AttemptInProgressException::class.java) {
                    assertThat(it.summary).isEqualTo(AttemptSummary(attempt.id, totalCount = 3, answeredCount = 1))
                }
        }

        @Test
        @DisplayName("同時に始めて先を越されたら、先に始まった挑戦を件数を添えて知らせる")
        fun reportsAttemptStartedConcurrently() {
            val (attempt, quizzes) = startWith(3)
            useCase.answer(attempt.id, quizzes[0].id, quizzes[0].correct())
            // 最初の確認では、まだ相手の挑戦が見えていない
            var checked = false
            val racing = object : AttemptRepository by repository {
                override fun findInProgress(userId: UUID) =
                    if (checked) repository.findInProgress(userId) else null.also { checked = true }
            }
            val racingUseCase = useCaseOn(racing)

            assertThatThrownBy { racingUseCase.start(DeliveryCriteria(), discardInProgress = false) }
                .isInstanceOfSatisfying(AttemptInProgressException::class.java) {
                    assertThat(it.summary).isEqualTo(AttemptSummary(attempt.id, totalCount = 3, answeredCount = 1))
                }
        }

        @Test
        @DisplayName("破棄を指定すると、中断中の挑戦を破棄して始め直す")
        fun discardsInProgress() {
            val (old, _) = startWith(2)

            val new = useCase.start(DeliveryCriteria(), discardInProgress = true)

            assertThat(new.id).isNotEqualTo(old.id)
            assertThat(repository.findById(old.id)?.status).isEqualTo(AttemptStatus.ABANDONED)
        }

        @Test
        @DisplayName("テナントが決まっていなければ何もしない")
        fun requiresTenant() {
            catalog.add()
            TenantContext.clear()

            assertThatThrownBy { useCase.start(DeliveryCriteria(), discardInProgress = false) }
                .isInstanceOf(IllegalStateException::class.java)
            assertThat(repository.findInProgress(user)).isNull()
        }
    }

    @Nested
    @DisplayName("回答")
    inner class Answering {
        @Test
        @DisplayName("正解すると、正誤・正解・解説と進み具合が返る")
        fun correctAnswer() {
            val (attempt, quizzes) = startWith(3)

            val result = useCase.answer(attempt.id, quizzes[1].id, quizzes[1].correct())

            assertThat(result).isEqualTo(
                AnswerResult(
                    isCorrect = true,
                    correctChoiceId = quizzes[1].correct(),
                    explanation = "問題 2 の解説",
                    sourceUrl = null,
                    answeredCount = 1,
                    totalCount = 3,
                ),
            )
        }

        @Test
        @DisplayName("間違えても、正解の選択肢を返す")
        fun wrongAnswer() {
            val (attempt, quizzes) = startWith(1)

            val result = useCase.answer(attempt.id, quizzes[0].id, quizzes[0].wrong())

            assertThat(result.isCorrect).isFalse()
            assertThat(result.correctChoiceId).isEqualTo(quizzes[0].correct())
        }

        @Test
        @DisplayName("複数選択は、すべての正解を過不足なく選んだときだけ正解になる")
        fun multipleCorrectChoicesRequireExactMatch() {
            val multi = catalog.add("複数正解の問題", correctCount = 2)
            val attempt = useCase.start(DeliveryCriteria(), discardInProgress = false)
            val c1 = multi.choices[0].id
            val c2 = multi.choices[1].id
            val wrong = multi.choices[2].id

            // 片方だけでは不正解
            val partial = useCase.answer(attempt.id, multi.id, listOf(c1))
            assertThat(partial.isCorrect).isFalse()
            assertThat(partial.correctChoiceIds).containsExactlyInAnyOrder(c1, c2)

            // 正解 2 つ + 不正解 1 つでも不正解
            val attempt2 = useCase.start(DeliveryCriteria(), discardInProgress = true)
            val extra = useCase.answer(attempt2.id, multi.id, listOf(c1, c2, wrong))
            assertThat(extra.isCorrect).isFalse()

            // 正解 2 つをちょうど選べば正解（順序は問わない）
            val attempt3 = useCase.start(DeliveryCriteria(), discardInProgress = true)
            val exact = useCase.answer(attempt3.id, multi.id, listOf(c2, c1))
            assertThat(exact.isCorrect).isTrue()
            assertThat(exact.correctChoiceIds).containsExactlyInAnyOrder(c1, c2)
        }

        @Test
        @DisplayName("この挑戦で出題していないクイズには回答できない")
        fun quizNotInAttempt() {
            val (attempt, _) = startWith(1)
            val other = catalog.add("出題していない問題")

            assertThatThrownBy { useCase.answer(attempt.id, other.id, other.correct()) }
                .isInstanceOf(QuizNotInAttemptException::class.java)
        }

        @Test
        @DisplayName("別のクイズの選択肢では回答できない")
        fun choiceOfAnotherQuiz() {
            val (attempt, quizzes) = startWith(2)

            assertThatThrownBy { useCase.answer(attempt.id, quizzes[0].id, quizzes[1].correct()) }
                .isInstanceOf(InvalidChoiceException::class.java)
        }

        @Test
        @DisplayName("出題後にクイズが編集され、選択肢が変わっていたら受け付けない")
        fun editedAfterDelivery() {
            val (attempt, quizzes) = startWith(1)
            catalog.edit(quizzes[0].id)

            assertThatThrownBy { useCase.answer(attempt.id, quizzes[0].id, quizzes[0].correct()) }
                .isInstanceOf(InvalidChoiceException::class.java)
        }

        @Test
        @DisplayName("出題後にクイズが削除されていたら受け付けない")
        fun withdrawnAfterDelivery() {
            val (attempt, quizzes) = startWith(1)
            catalog.withdraw(quizzes[0].id)

            assertThatThrownBy { useCase.answer(attempt.id, quizzes[0].id, quizzes[0].correct()) }
                .isInstanceOf(QuizNoLongerAvailableException::class.java)
        }

        @Test
        @DisplayName("終わった挑戦には回答できない")
        fun finishedAttempt() {
            val (attempt, quizzes) = startWith(2)
            useCase.complete(attempt.id)

            assertThatThrownBy { useCase.answer(attempt.id, quizzes[0].id, quizzes[0].correct()) }
                .isInstanceOf(AttemptAlreadyFinishedException::class.java)
        }

        @Test
        @DisplayName("他人の挑戦は、存在しないものとして扱う")
        fun anotherUsersAttempt() {
            val (attempt, quizzes) = startWith(1)
            UserContext.set(CurrentUser(UUID.randomUUID()))

            assertThatThrownBy { useCase.answer(attempt.id, quizzes[0].id, quizzes[0].correct()) }
                .isInstanceOf(AttemptNotFoundException::class.java)
            assertThatThrownBy { useCase.resume(attempt.id) }
                .isInstanceOf(AttemptNotFoundException::class.java)
        }
    }

    @Nested
    @DisplayName("再開")
    inner class Resume {
        @Test
        @DisplayName("出題した順のまま返る。引き直した結果の順序には頼らない")
        fun keepsDeliveryOrder() {
            val (attempt, quizzes) = startWith(3)

            val resumed = useCase.resume(attempt.id)

            assertThat(resumed.quizzes.map { it.id }).containsExactlyElementsOf(quizzes.map { it.id })
        }

        @Test
        @DisplayName("選択肢の並びは、再開しても結果でも開始時と変わらない")
        fun keepsChoiceOrder() {
            val (attempt, _) = startWith(3)
            val started = attempt.quizzes.map { it.choices }

            assertThat(useCase.resume(attempt.id).quizzes.map { it.choices }).isEqualTo(started)
            assertThat(useCase.complete(attempt.id).results.map { it.choices }).isEqualTo(started)
        }

        @Test
        @DisplayName("回答済みのクイズが分かる")
        fun answeredQuizIds() {
            val (attempt, quizzes) = startWith(3)
            useCase.answer(attempt.id, quizzes[2].id, quizzes[2].wrong())

            assertThat(useCase.resume(attempt.id).answeredQuizIds).containsExactly(quizzes[2].id)
        }

        @Test
        @DisplayName("削除されたクイズは外し、外した数を返す")
        fun excludesWithdrawn() {
            val (attempt, quizzes) = startWith(3)
            catalog.withdraw(quizzes[1].id)

            val resumed = useCase.resume(attempt.id)

            assertThat(resumed.quizzes.map { it.id }).containsExactly(quizzes[0].id, quizzes[2].id)
            assertThat(resumed.excludedCount).isEqualTo(1)
        }

        @Test
        @DisplayName("編集されたクイズは、新しい選択肢で返る")
        fun returnsEditedChoices() {
            val (attempt, quizzes) = startWith(1)
            val edited = catalog.edit(quizzes[0].id)

            assertThat(useCase.resume(attempt.id).quizzes.single().choices)
                .containsExactlyInAnyOrderElementsOf(edited.choices)
        }

        @Test
        @DisplayName("中断中の挑戦が無ければ null")
        fun noCurrent() {
            assertThat(useCase.current()).isNull()

            val (attempt, _) = startWith(1)
            assertThat(useCase.current()?.id).isEqualTo(attempt.id)
        }
    }

    @Nested
    @DisplayName("完了と破棄")
    inner class Finish {
        @Test
        @DisplayName("正答数と、全問の正誤・解説を出題順に返す。未回答は不正解として並ぶ")
        fun completeReturnsResults() {
            val (attempt, quizzes) = startWith(3)
            useCase.answer(attempt.id, quizzes[0].id, quizzes[0].correct())
            useCase.answer(attempt.id, quizzes[1].id, quizzes[1].wrong())

            val result = useCase.complete(attempt.id)

            assertThat(result.status).isEqualTo("completed")
            assertThat(listOf(result.totalCount, result.answeredCount, result.correctCount)).containsExactly(3, 2, 1)
            assertThat(result.results.map { Triple(it.quizId, it.selectedChoiceId, it.isCorrect) }).containsExactly(
                Triple(quizzes[0].id, quizzes[0].correct(), true),
                Triple(quizzes[1].id, quizzes[1].wrong(), false),
                Triple(quizzes[2].id, null, false),
            )
            assertThat(result.results.map { it.explanation }).containsExactly("問題 1 の解説", "問題 2 の解説", "問題 3 の解説")
        }

        @Test
        @DisplayName("削除されたクイズは結果の一覧から外れる。出題数には数えたまま")
        fun resultsExcludeWithdrawn() {
            val (attempt, quizzes) = startWith(3)
            catalog.withdraw(quizzes[0].id)

            val result = useCase.complete(attempt.id)

            assertThat(result.results.map { it.quizId }).containsExactly(quizzes[1].id, quizzes[2].id)
            assertThat(result.totalCount).isEqualTo(3)
        }

        @Test
        @DisplayName("完了済みの挑戦をもう一度完了しても、結果を返す")
        fun completeIsRepeatable() {
            val (attempt, _) = startWith(1)
            val first = useCase.complete(attempt.id)

            assertThat(useCase.complete(attempt.id)).isEqualTo(first)
        }

        @Test
        @DisplayName("破棄した挑戦は完了できず、もう一度破棄もできない")
        fun abandonedAttempt() {
            val (attempt, _) = startWith(1)
            useCase.abandon(attempt.id)

            assertThat(useCase.current()).isNull()
            assertThatThrownBy { useCase.complete(attempt.id) }
                .isInstanceOf(AttemptAlreadyFinishedException::class.java)
            assertThatThrownBy { useCase.abandon(attempt.id) }
                .isInstanceOf(AttemptAlreadyFinishedException::class.java)
        }
    }

    /**
     * 共有のアカウント（デモ）で、前に来た人が解きかけてやめた挑戦（DEV-254）。
     * 次に来た人に再開か破棄かを選ばせず、しばらく答えていなければ破棄して始める
     */
    @Nested
    @DisplayName("共有のアカウント")
    inner class SharedAccount {
        // 時計を進めて「しばらく答えていない」を作る。偽の保存先は、始めた時刻と答えた時刻を時計より少しあとのいまの時刻で付けるため、
        // DB で始める経路では 1 秒多く進める
        private val clock = MutableClock(Instant.now())

        /** DB で始める経路（起動の直後など） */
        private val inDatabase =
            AttemptUseCase(repository, catalog, reviews, fakeTenantTransaction(), AttemptMemory.disabled(), clock)

        /** メモリで始める経路（DEV-240）。保存は同じスレッドで済ませる */
        private val inMemory = AttemptUseCase(
            repository,
            object : QuizCatalog by catalog {
                override fun selectFromMemory(criteria: DeliveryCriteria) = catalog.select(criteria, user)
            },
            reviews,
            fakeTenantTransaction(),
            AttemptMemory(true, Runnable::run, Duration.ofHours(1), Duration.ofSeconds(1)),
            clock,
        )

        @BeforeEach
        fun setUpShared() {
            UserContext.set(CurrentUser(user, shared = true))
            (1..3).forEach { catalog.add("問題 $it") }
        }

        private fun AttemptUseCase.startNew() = start(DeliveryCriteria(), discardInProgress = false)

        @Test
        @DisplayName("10 分以上答えていない中断中の挑戦は、知らせずに破棄して始める")
        fun discardsLeftAttempt() {
            val left = inDatabase.startNew()
            clock.advance(AttemptStart.SHARED_IDLE_LIMIT.plusSeconds(1))

            val started = inDatabase.startNew()

            assertThat(started.id).isNotEqualTo(left.id)
            assertThat(repository.findById(left.id)?.status).isEqualTo(AttemptStatus.ABANDONED)
        }

        @Test
        @DisplayName("10 分たっていなければ、同じときに解いている人の挑戦として今どおり知らせる")
        fun keepsRecentAttempt() {
            inDatabase.startNew()
            clock.advance(AttemptStart.SHARED_IDLE_LIMIT.minusSeconds(1))

            assertThatThrownBy { inDatabase.startNew() }.isInstanceOf(AttemptInProgressException::class.java)
        }

        @Test
        @DisplayName("共有でないアカウントは、時間がたっても今どおり知らせる")
        fun ownAccountIsAlwaysAsked() {
            UserContext.set(CurrentUser(user))
            inDatabase.startNew()
            clock.advance(Duration.ofDays(1))

            assertThatThrownBy { inDatabase.startNew() }.isInstanceOf(AttemptInProgressException::class.java)
        }

        @Test
        @DisplayName("メモリで始めるときも、やめた挑戦を破棄して始め、破棄を裏で保存する")
        fun discardsLeftAttemptInMemory() {
            val left = inMemory.startNew()
            clock.advance(AttemptStart.SHARED_IDLE_LIMIT)

            val started = inMemory.startNew()

            assertThat(started.id).isNotEqualTo(left.id)
            assertThat(repository.findById(left.id)?.status).isEqualTo(AttemptStatus.ABANDONED)
            assertThat(repository.findById(started.id)?.status).isEqualTo(AttemptStatus.IN_PROGRESS)
        }

        @Test
        @DisplayName("答えるたびに数え直す。最後に答えてから 10 分たっていなければ知らせる")
        fun answeringKeepsAttempt() {
            val attempt = inMemory.startNew()
            clock.advance(Duration.ofMinutes(9))
            val quiz = attempt.quizzes.first()
            inMemory.answer(attempt.id, quiz.id, quiz.choices.first().id)
            clock.advance(Duration.ofMinutes(9))

            assertThatThrownBy { inMemory.startNew() }.isInstanceOf(AttemptInProgressException::class.java)
        }

        @Test
        @DisplayName("やめた挑戦は、中断中として見せない。10 分たっていなければ見せる")
        fun hidesLeftAttempt() {
            val attempt = inDatabase.startNew()
            assertThat(inDatabase.current()?.id).isEqualTo(attempt.id)

            clock.advance(AttemptStart.SHARED_IDLE_LIMIT.plusSeconds(1))

            assertThat(inDatabase.current()).isNull()
        }
    }
}

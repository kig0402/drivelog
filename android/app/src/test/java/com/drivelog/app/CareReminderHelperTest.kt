package com.drivelog.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Calendar

class CareReminderHelperTest {

    private fun alert(
        id: String,
        title: String = "워셔액 보충",
        due: String = CareReminderHelper.DUE_SOON,
        priority: Int = 80,
        body: String = "잔여 4일"
    ) = CareReminderHelper.CareAlert(id, "lightcare", title, body, due, priority)

    @Test
    fun `parseAlerts는 필드를 읽고 빈 id를 버리며 dueStatus를 보정한다`() {
        val raw = """
            [
              {"id":"lightcare_light_washer","kind":"lightcare","title":"워셔액 보충","body":"잔여 4일","dueStatus":"soon","priority":81},
              {"id":"","kind":"lightcare","title":"빈 id","body":"","dueStatus":"soon","priority":0},
              {"id":"cons_cons_wiper","kind":"consumable","title":"와이퍼","body":"잔여 3일","dueStatus":"weird","priority":78}
            ]
        """.trimIndent()
        val alerts = CareReminderHelper.parseAlerts(raw)
        assertEquals(2, alerts.size)
        assertEquals("lightcare_light_washer", alerts[0].id)
        assertEquals("soon", alerts[0].dueStatus)
        assertEquals(81, alerts[0].priority)
        // 알 수 없는 dueStatus 는 soon 으로 보정
        assertEquals("soon", alerts[1].dueStatus)
        assertTrue(CareReminderHelper.parseAlerts("not-json").isEmpty())
        assertTrue(CareReminderHelper.parseAlerts(null).isEmpty())
    }

    @Test
    fun `stateToJson과 parseState는 이력을 그대로 왕복한다`() {
        val state = mutableMapOf(
            "cons_cons_wiper" to CareReminderHelper.NotifyRecord("overdue", 1000L),
            "lightcare_light_washer" to CareReminderHelper.NotifyRecord("soon", 2000L)
        )
        val restored = CareReminderHelper.parseState(CareReminderHelper.stateToJson(state))
        assertEquals(2, restored.size)
        assertEquals("overdue", restored["cons_cons_wiper"]?.dueStatus)
        assertEquals(1000L, restored["cons_cons_wiper"]?.lastNotifiedMs)
        assertEquals("soon", restored["lightcare_light_washer"]?.dueStatus)
    }

    @Test
    fun `selectImmediate는 신규 진입과 soon에서 overdue 승격만 즉시 알린다`() {
        val state = mapOf(
            "same" to CareReminderHelper.NotifyRecord("soon", 100L),
            "escalated" to CareReminderHelper.NotifyRecord("soon", 100L),
            "already_overdue" to CareReminderHelper.NotifyRecord("overdue", 100L)
        )
        val alerts = listOf(
            alert("new"),
            alert("same", due = "soon"),
            alert("escalated", due = "overdue", priority = 110),
            alert("already_overdue", due = "overdue", priority = 120)
        )
        val immediate = CareReminderHelper.selectImmediate(alerts, state, nowMs = 200L)
        assertEquals(listOf("new", "escalated"), immediate.map { it.id })
    }

    @Test
    fun `오늘 완료로 목록에서 빠진 항목은 이력이 지워져 다음 임박 때 다시 알린다`() {
        val state = mutableMapOf(
            "lightcare_light_washer" to CareReminderHelper.NotifyRecord("soon", 100L),
            "cons_cons_wiper" to CareReminderHelper.NotifyRecord("overdue", 100L)
        )
        val alerts = listOf(alert("cons_cons_wiper", due = "overdue"))
        CareReminderHelper.pruneState(state, alerts)
        assertFalse(state.containsKey("lightcare_light_washer"))
        assertTrue(state.containsKey("cons_cons_wiper"))

        // 다시 85% 이상으로 진입하면 이력이 없으므로 즉시 알림 대상이 된다
        val reentered = listOf(alert("lightcare_light_washer", due = "soon"))
        assertEquals(1, CareReminderHelper.selectImmediate(reentered, state, 500L).size)
        assertEquals(1, CareReminderHelper.selectDaily(reentered, state, 500L).size)
    }

    @Test
    fun `selectDaily는 같은 id와 dueStatus에 대해 7일 쿨다운을 지킨다`() {
        val day = 24L * 60 * 60 * 1000
        val now = 10 * day
        val state = mapOf(
            "recent" to CareReminderHelper.NotifyRecord("soon", now - 6 * day),
            "cooled" to CareReminderHelper.NotifyRecord("soon", now - 7 * day),
            "escalated" to CareReminderHelper.NotifyRecord("soon", now - day)
        )
        val alerts = listOf(
            alert("recent", due = "soon"),
            alert("cooled", due = "soon"),
            alert("escalated", due = "overdue", priority = 110),
            alert("never", due = "soon")
        )
        val daily = CareReminderHelper.selectDaily(alerts, state, now)
        assertEquals(listOf("cooled", "escalated", "never"), daily.map { it.id })
        // 6일 경과 항목은 아직 쿨다운 중
        assertFalse(daily.any { it.id == "recent" })
    }

    @Test
    fun `recordNotified는 알림 대상의 상태와 시각을 기록한다`() {
        val state = mutableMapOf<String, CareReminderHelper.NotifyRecord>()
        val alerts = listOf(alert("a", due = "soon"), alert("b", due = "overdue"))
        CareReminderHelper.recordNotified(state, alerts, 777L)
        assertEquals(CareReminderHelper.NotifyRecord("soon", 777L), state["a"])
        assertEquals(CareReminderHelper.NotifyRecord("overdue", 777L), state["b"])
        // 기록 직후에는 즉시 알림 대상에서 빠진다
        assertTrue(CareReminderHelper.selectImmediate(alerts, state, 800L).isEmpty())
    }

    @Test
    fun `알림 문구 - 1건이면 항목명과 시기, 여러 건이면 묶음 요약`() {
        val oneSoon = listOf(alert("lightcare_light_washer", title = "워셔액 보충", due = "soon", body = "잔여 4일"))
        assertEquals("워셔액 보충 교체 시기 임박", CareReminderHelper.buildNotificationTitle(oneSoon))
        assertEquals("잔여 4일", CareReminderHelper.buildNotificationSummary(oneSoon))
        assertEquals("잔여 4일", CareReminderHelper.buildNotificationBigText(oneSoon))

        val oneOverdue = listOf(alert("lightcare_light_wiper", title = "와이퍼 교체", due = "overdue", body = "5일 초과"))
        assertEquals("와이퍼 교체 교체 시기 지남", CareReminderHelper.buildNotificationTitle(oneOverdue))
        assertEquals("5일 초과", CareReminderHelper.buildNotificationSummary(oneOverdue))

        val many = listOf(
            alert("lightcare_light_washer", title = "워셔액 보충", due = "soon", priority = 81, body = "잔여 4일"),
            alert("lightcare_light_wiper", title = "와이퍼 교체", due = "overdue", priority = 105, body = "3일 초과"),
            alert("cons_cons_wiper", title = "와이퍼", due = "soon", priority = 88, body = "잔여 1,000km")
        )
        assertEquals("챙겨야 할 차량 케어 3건", CareReminderHelper.buildNotificationTitle(many))
        // 우선순위 정렬: 기한 초과(와이퍼 교체) → 주요 소모품 임박(와이퍼 88) → 소소한 소모품 임박(워셔액 81)
        assertEquals("와이퍼 교체 외 2건", CareReminderHelper.buildNotificationSummary(many))
        val big = CareReminderHelper.buildNotificationBigText(many)
        val lines = big.split("\n")
        assertEquals(3, lines.size)
        assertTrue(lines[0].contains("와이퍼 교체") && lines[0].contains("기한 초과"))
        assertTrue(lines[1].contains("와이퍼") && lines[1].contains("임박"))
        assertTrue(lines[2].contains("워셔액 보충") && lines[2].contains("임박"))
    }

    @Test
    fun `다음 오전 9시 알람 시각은 지났으면 내일 9시`() {
        val cal = Calendar.getInstance()
        cal.set(2026, Calendar.DECEMBER, 31, 8, 30, 0)
        cal.set(Calendar.MILLISECOND, 0)
        val before9 = cal.timeInMillis
        val next1 = Calendar.getInstance().apply { timeInMillis = CareReminderHelper.nextDailyCheckMillis(before9) }
        assertEquals(2026, next1.get(Calendar.YEAR))
        assertEquals(Calendar.DECEMBER, next1.get(Calendar.MONTH))
        assertEquals(31, next1.get(Calendar.DAY_OF_MONTH))
        assertEquals(9, next1.get(Calendar.HOUR_OF_DAY))
        assertEquals(0, next1.get(Calendar.MINUTE))

        cal.set(2026, Calendar.DECEMBER, 31, 9, 0, 0)
        val at9 = cal.timeInMillis
        val next2 = Calendar.getInstance().apply { timeInMillis = CareReminderHelper.nextDailyCheckMillis(at9) }
        assertEquals(1, next2.get(Calendar.DAY_OF_MONTH))
        assertEquals(9, next2.get(Calendar.HOUR_OF_DAY))
        assertEquals(Calendar.JANUARY, next2.get(Calendar.MONTH))
    }
}

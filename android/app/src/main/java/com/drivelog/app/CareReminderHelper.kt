package com.drivelog.app

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar

/**
 * 드라이브로그 v1.0.49 — 소모품·케어 푸시 알림.
 *
 * 웹(docs/app.js)이 buildCareAlerts() 결과(주요 소모품 ≥85%, 소소한 소모품 ≥85%, 직접 등록 알림 D-7 이내)를
 * syncCareNotifications 로 넘겨주면 SharedPreferences 에 저장하고, 아래 규칙으로 로컬 알림을 띄운다.
 *
 *  - 신규 임박 진입(이력 없음) 또는 임박 → 기한 초과(soon→overdue) 승격: 동기화 시 즉시 1회.
 *  - 이후 매일 오전 09:00경(inexact) CareReminderReceiver 점검에서 같은 id + 같은 dueStatus 에 대해
 *    최소 7일(COOLDOWN_MS) 간격으로만 다시 알린다.
 *  - 알림 목록에서 사라진 항목(오늘 완료 등으로 85% 미만 복귀)은 이력을 지워 다음 임박 때 새로 알린다.
 *  - 알림 권한이 없거나 사용자가 알림을 끈 경우 조용히 건너뛰고 이력도 갱신하지 않는다.
 */
object CareReminderHelper {

    const val CHANNEL_ID = "drivelog_care_reminders"
    const val CHANNEL_NAME = "소모품·케어 알림"
    const val NOTIF_ID = 41049
    const val ACTION_DAILY_CHECK = "com.drivelog.app.CARE_DAILY_CHECK"
    const val REQ_CODE_DAILY_ALARM = 51049
    const val COOLDOWN_MS = 7L * 24 * 60 * 60 * 1000
    const val DAILY_CHECK_HOUR = 9

    const val DUE_SOON = "soon"
    const val DUE_OVERDUE = "overdue"
    const val OPEN_TAB_CARE = "care"

    data class CareAlert(
        val id: String,
        val kind: String,
        val title: String,
        val body: String,
        val dueStatus: String,
        val priority: Int
    )

    /** 같은 id + dueStatus 에 대해 마지막으로 알린 시각 */
    data class NotifyRecord(
        val dueStatus: String,
        val lastNotifiedMs: Long
    )

    fun parseAlerts(rawJson: String?): List<CareAlert> {
        if (rawJson.isNullOrBlank()) return emptyList()
        val out = mutableListOf<CareAlert>()
        try {
            val arr = JSONArray(rawJson)
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val id = obj.optString("id", "").trim()
                if (id.isEmpty()) continue
                val due = if (obj.optString("dueStatus", "") == DUE_OVERDUE) DUE_OVERDUE else DUE_SOON
                out.add(
                    CareAlert(
                        id = id,
                        kind = obj.optString("kind", ""),
                        title = obj.optString("title", ""),
                        body = obj.optString("body", ""),
                        dueStatus = due,
                        priority = obj.optInt("priority", 0)
                    )
                )
            }
        } catch (_: Exception) {
            return emptyList()
        }
        return out
    }

    fun parseState(rawJson: String?): MutableMap<String, NotifyRecord> {
        val out = mutableMapOf<String, NotifyRecord>()
        if (rawJson.isNullOrBlank()) return out
        try {
            val obj = JSONObject(rawJson)
            val keys = obj.keys()
            while (keys.hasNext()) {
                val id = keys.next()
                val rec = obj.optJSONObject(id) ?: continue
                val due = if (rec.optString("dueStatus", "") == DUE_OVERDUE) DUE_OVERDUE else DUE_SOON
                out[id] = NotifyRecord(due, rec.optLong("lastNotifiedMs", 0L))
            }
        } catch (_: Exception) {
            return mutableMapOf()
        }
        return out
    }

    fun stateToJson(state: Map<String, NotifyRecord>): String {
        val root = JSONObject()
        try {
            for ((id, rec) in state) {
                root.put(id, JSONObject().apply {
                    put("dueStatus", rec.dueStatus)
                    put("lastNotifiedMs", rec.lastNotifiedMs)
                })
            }
        } catch (_: Exception) {
        }
        return root.toString()
    }

    /** 알림 목록에서 빠진 항목(완료·복귀)의 이력을 지워 다음 임박 때 새로 알릴 수 있게 한다. */
    fun pruneState(state: MutableMap<String, NotifyRecord>, alerts: List<CareAlert>) {
        val ids = alerts.map { it.id }.toSet()
        state.keys.retainAll(ids)
    }

    /** 동기화 시 즉시 알림 대상: 이력 없음(신규 진입) 또는 soon → overdue 승격. */
    fun selectImmediate(
        alerts: List<CareAlert>,
        state: Map<String, NotifyRecord>,
        @Suppress("UNUSED_PARAMETER") nowMs: Long
    ): List<CareAlert> {
        return alerts.filter { alert ->
            val rec = state[alert.id]
            rec == null || (rec.dueStatus != alert.dueStatus && alert.dueStatus == DUE_OVERDUE)
        }
    }

    /** 매일 오전 9시 점검 대상: 이력 없음 · dueStatus 변경 · 같은 상태로 쿨다운(7일) 경과. */
    fun selectDaily(
        alerts: List<CareAlert>,
        state: Map<String, NotifyRecord>,
        nowMs: Long
    ): List<CareAlert> {
        return alerts.filter { alert ->
            val rec = state[alert.id] ?: return@filter true
            if (rec.dueStatus != alert.dueStatus) return@filter true
            nowMs - rec.lastNotifiedMs >= COOLDOWN_MS
        }
    }

    fun recordNotified(state: MutableMap<String, NotifyRecord>, alerts: List<CareAlert>, nowMs: Long) {
        for (alert in alerts) {
            state[alert.id] = NotifyRecord(alert.dueStatus, nowMs)
        }
    }

    private fun sortedForDisplay(eligible: List<CareAlert>): List<CareAlert> {
        return eligible.sortedWith(
            compareByDescending<CareAlert> { if (it.dueStatus == DUE_OVERDUE) 1 else 0 }
                .thenByDescending { it.priority }
        )
    }

    /** 1건이면 항목명 + 시기 문구, 여러 건이면 묶음 제목. */
    fun buildNotificationTitle(eligible: List<CareAlert>): String {
        if (eligible.isEmpty()) return ""
        if (eligible.size == 1) {
            val a = eligible[0]
            val stateText = if (a.dueStatus == DUE_OVERDUE) "교체 시기 지남" else "교체 시기 임박"
            return "${a.title} $stateText".trim()
        }
        return "챙겨야 할 차량 케어 ${eligible.size}건"
    }

    /** 1건이면 본문, 여러 건이면 "첫 항목 외 N건". */
    fun buildNotificationSummary(eligible: List<CareAlert>): String {
        if (eligible.isEmpty()) return ""
        val sorted = sortedForDisplay(eligible)
        if (sorted.size == 1) return sorted[0].body.ifBlank { if (sorted[0].dueStatus == DUE_OVERDUE) "교체·점검 시기를 지났습니다." else "교체·점검 시기가 다가옵니다." }
        return "${sorted[0].title} 외 ${sorted.size - 1}건"
    }

    /** 여러 건일 때 펼쳐 보기 본문. */
    fun buildNotificationBigText(eligible: List<CareAlert>): String {
        val sorted = sortedForDisplay(eligible)
        if (sorted.size == 1) return buildNotificationSummary(sorted)
        return sorted.joinToString("\n") { a ->
            val tag = if (a.dueStatus == DUE_OVERDUE) "기한 초과" else "임박"
            "· ${a.title} ($tag)${if (a.body.isNotBlank()) " — ${a.body}" else ""}"
        }
    }

    // ==================== Android 런타임 (알림 발송 · 알람 예약) ====================

    fun handleSync(context: Context, alertsJson: String, enabled: Boolean) {
        DrivePrefs.setCareNotifEnabled(context, enabled)
        val alerts = parseAlerts(alertsJson)
        DrivePrefs.saveCareAlertsJson(context, alertsJson)

        val state = parseState(DrivePrefs.loadCareNotifState(context))
        pruneState(state, alerts)

        if (alerts.isEmpty()) {
            try {
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                nm?.cancel(NOTIF_ID)
            } catch (_: Exception) {
            }
        }

        if (enabled) {
            val now = System.currentTimeMillis()
            val immediate = selectImmediate(alerts, state, now)
            if (immediate.isNotEmpty() && postNotification(context, immediate)) {
                recordNotified(state, immediate, now)
            }
        }
        DrivePrefs.saveCareNotifState(context, stateToJson(state))
        ensureDailyAlarm(context)
    }

    fun runDailyCheck(context: Context) {
        if (!DrivePrefs.isCareNotifEnabled(context)) return
        val alerts = parseAlerts(DrivePrefs.loadCareAlertsJson(context))
        val state = parseState(DrivePrefs.loadCareNotifState(context))
        pruneState(state, alerts)
        val now = System.currentTimeMillis()
        val eligible = selectDaily(alerts, state, now)
        if (eligible.isNotEmpty() && postNotification(context, eligible)) {
            recordNotified(state, eligible, now)
        }
        DrivePrefs.saveCareNotifState(context, stateToJson(state))
    }

    private fun hasNotificationPermission(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                context, Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) return false
        }
        return try {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.areNotificationsEnabled() ?: false
        } catch (_: Exception) {
            false
        }
    }

    fun postNotification(context: Context, eligible: List<CareAlert>): Boolean {
        if (eligible.isEmpty()) return false
        if (!hasNotificationPermission(context)) return false
        try {
            ensureChannel(context)
            val sorted = sortedForDisplay(eligible)
            val title = buildNotificationTitle(sorted)
            val summary = buildNotificationSummary(sorted)
            val big = buildNotificationBigText(sorted)

            val tapIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(DriveNotificationListener.EXTRA_OPEN_TAB, OPEN_TAB_CARE)
            }
            val pending = PendingIntent.getActivity(
                context,
                NOTIF_ID,
                tapIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val notif = NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_drive)
                .setContentTitle(title)
                .setContentText(summary)
                .setStyle(NotificationCompat.BigTextStyle().bigText(big))
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setAutoCancel(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(pending)
                .build()

            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return false
            nm.notify(NOTIF_ID, notif)
            return true
        } catch (_: Exception) {
            return false
        }
    }

    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                if (nm.getNotificationChannel(CHANNEL_ID) == null) {
                    val channel = NotificationChannel(
                        CHANNEL_ID,
                        CHANNEL_NAME,
                        NotificationManager.IMPORTANCE_DEFAULT
                    ).apply {
                        description = "소모품·소소한 소모품 교체 시기가 다가오거나 지났을 때 알려줍니다."
                        setShowBadge(true)
                    }
                    nm.createNotificationChannel(channel)
                }
            } catch (_: Exception) {
            }
        }
    }

    /** 다음 오전 09:00 (이미 지났으면 내일 09:00) */
    fun nextDailyCheckMillis(nowMs: Long = System.currentTimeMillis()): Long {
        val cal = Calendar.getInstance()
        cal.timeInMillis = nowMs
        cal.set(Calendar.HOUR_OF_DAY, DAILY_CHECK_HOUR)
        cal.set(Calendar.MINUTE, 0)
        cal.set(Calendar.SECOND, 0)
        cal.set(Calendar.MILLISECOND, 0)
        if (cal.timeInMillis <= nowMs) cal.add(Calendar.DAY_OF_YEAR, 1)
        return cal.timeInMillis
    }

    /**
     * 매일 오전 09:00경 inexact 반복 알람. exact 알람 권한(SCHEDULE_EXACT_ALARM)이 필요 없고
     * Doze 중에는 시스템이 다음 유지보수 시점에 함께 깨워 배터리 부담이 거의 없다.
     */
    fun ensureDailyAlarm(context: Context) {
        try {
            val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            am.setInexactRepeating(
                AlarmManager.RTC_WAKEUP,
                nextDailyCheckMillis(),
                AlarmManager.INTERVAL_DAY,
                dailyCheckPendingIntent(context)
            )
        } catch (_: Exception) {
        }
    }

    fun cancelDailyAlarm(context: Context) {
        try {
            val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            am.cancel(dailyCheckPendingIntent(context))
        } catch (_: Exception) {
        }
    }

    private fun dailyCheckPendingIntent(context: Context): PendingIntent {
        val intent = Intent(context, CareReminderReceiver::class.java).apply {
            action = ACTION_DAILY_CHECK
        }
        return PendingIntent.getBroadcast(
            context,
            REQ_CODE_DAILY_ALARM,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }
}

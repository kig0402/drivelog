package com.drivelog.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class DriveNotificationListener : NotificationListenerService() {

    companion object {
        const val BROADCAST_HIPASS_DETECTED = "com.drivelog.app.HIPASS_DETECTED"
        const val EXTRA_HIPASS_JSON = "hipass_json"

        // 신한카드 '간편 모바일 명세서' 도착 → 하이패스 사용내역 등록 안내 (v1.0.47)
        const val STATEMENT_CHANNEL_ID = "drivelog_shinhan_statement"
        const val STATEMENT_NOTIF_ID = 41027
        const val EXTRA_OPEN_TAB = "open_tab"
        const val EXTRA_OPEN_ACTION = "open_action"
        const val OPEN_TAB_LEDGER = "ledger"
        const val OPEN_ACTION_ADD_OTHER_HIPASS = "add_other_hipass"
        const val BROADCAST_OPEN_ACTION = "com.drivelog.app.OPEN_ACTION"
        const val NOTIF_TITLE_STATEMENT = "드라이브로그 · 하이패스 사용내역 등록"
        const val NOTIF_BODY_STATEMENT = "하이패스 사용내역 등록이 가능합니다. 탭해서 차계부 기타에 바로 등록하세요."
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        if (sbn.packageName == applicationContext.packageName) return
        if (!DrivePrefs.isHipassAutoEnabled(this)) return

        val extras = sbn.notification?.extras ?: return
        val combined = extractNotificationText(extras)
        if (combined.isBlank()) return

        val parsed = PaymentNotificationParser.parse(combined)
        if (parsed == null) {
            // 금액 없는 신한카드 '간편 모바일 명세서' 도착 안내 → 하이패스 등록 가능 알림
            if (PaymentNotificationParser.isShinhanStatementNotice(combined)) {
                handleShinhanStatementNotice(combined)
            }
            return
        }

        val postMs = if (sbn.postTime > 0) sbn.postTime else System.currentTimeMillis()
        val dateStr = SimpleDateFormat("yyyy-MM-dd", Locale.KOREA).format(Date(postMs))
        val minuteBucket = postMs / 60000L
        val dedupHash = "${parsed.category}_${minuteBucket}_${parsed.amount}"
        val id = "${parsed.category}_${postMs}_${parsed.amount}"
        val flat = combined.replace('\n', ' ')
        val memoSnippet = if (flat.length > 80) flat.substring(0, 80) + "…" else flat

        val item = JSONObject().apply {
            put("id", id)
            put("category", parsed.category)
            put("date", dateStr)
            put("title", parsed.title)
            put("totalCost", parsed.amount)
            put("memo", "결제 알림 자동 인식 · $memoSnippet")
            put("dedupHash", dedupHash)
            put("createdAt", postMs)
        }

        val added = DrivePrefs.appendPendingHipass(this, item)
        if (added) {
            val intent = Intent(BROADCAST_HIPASS_DETECTED).apply {
                setPackage(packageName)
                putExtra(EXTRA_HIPASS_JSON, item.toString())
            }
            sendBroadcast(intent)
        }
    }

    /** 신한카드 간편 모바일 명세서 안내: 같은 본문은 6시간 안에 한 번만 알림을 띄운다. */
    private fun handleShinhanStatementNotice(rawText: String) {
        try {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (!nm.areNotificationsEnabled()) return
        } catch (_: Exception) {
        }
        val nowMs = System.currentTimeMillis()
        val dedupHash = PaymentNotificationParser.statementNoticeDedupHash(rawText)
        if (!DrivePrefs.shouldPostShinhanStatementNotice(this, dedupHash, nowMs)) return
        showShinhanStatementNotification()
    }

    private fun showShinhanStatementNotification() {
        ensureStatementNotificationChannel()
        val tapIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_OPEN_TAB, OPEN_TAB_LEDGER)
            putExtra(EXTRA_OPEN_ACTION, OPEN_ACTION_ADD_OTHER_HIPASS)
        }
        val pending = PendingIntent.getActivity(
            this, STATEMENT_NOTIF_ID, tapIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notif = NotificationCompat.Builder(this, STATEMENT_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_drive)
            .setContentTitle(NOTIF_TITLE_STATEMENT)
            .setContentText(NOTIF_BODY_STATEMENT)
            .setStyle(NotificationCompat.BigTextStyle().bigText(NOTIF_BODY_STATEMENT))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_EVENT)
            .setAutoCancel(true)
            .setContentIntent(pending)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .build()
        try {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.notify(STATEMENT_NOTIF_ID, notif)
        } catch (_: Exception) {
        }
    }

    private fun ensureStatementNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                if (nm.getNotificationChannel(STATEMENT_CHANNEL_ID) == null) {
                    val channel = NotificationChannel(
                        STATEMENT_CHANNEL_ID,
                        "신한카드 명세서 · 하이패스 등록 알림",
                        NotificationManager.IMPORTANCE_HIGH
                    ).apply {
                        description = "신한카드 간편 모바일 명세서가 도착하면 하이패스 사용내역 등록을 안내합니다."
                        enableVibration(true)
                        setShowBadge(true)
                    }
                    nm.createNotificationChannel(channel)
                }
            } catch (_: Exception) {
            }
        }
    }

    /**
     * 알림의 모든 텍스트 계열 extra를 모아 중복 줄/빈 줄을 제거한 하나의 텍스트로 합친다.
     * 삼성 메시지·카카오톡 RCS 카드 알림처럼 MessagingStyle(EXTRA_MESSAGES)만 채워지는 알림,
     * EXTRA_TEXT_LINES / EXTRA_SUB_TEXT / EXTRA_INFO_TEXT / EXTRA_SUMMARY_TEXT 를 쓰는 알림까지 대응.
     */
    private fun extractNotificationText(extras: Bundle): String {
        val lines = LinkedHashSet<String>()
        fun addLines(raw: CharSequence?) {
            val s = raw?.toString() ?: return
            for (part in s.split('\n', '\r')) {
                val norm = part.replace(WHITESPACE_PATTERN, " ").trim()
                if (norm.isNotEmpty()) lines.add(norm)
            }
        }

        addLines(extras.getCharSequence(Notification.EXTRA_TITLE))

        // MessagingStyle: 가장 최근 메시지의 발신자/본문
        val newest = extractNewestMessage(extras)
        if (newest != null) {
            addLines(newest.first)
            addLines(newest.second)
        }

        addLines(extras.getCharSequence(Notification.EXTRA_TEXT))
        addLines(extras.getCharSequence(Notification.EXTRA_BIG_TEXT))
        val textLines = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)
        if (textLines != null) {
            for (line in textLines) addLines(line)
        }
        addLines(extras.getCharSequence(Notification.EXTRA_SUB_TEXT))
        addLines(extras.getCharSequence(Notification.EXTRA_INFO_TEXT))
        addLines(extras.getCharSequence(Notification.EXTRA_SUMMARY_TEXT))

        return lines.joinToString("\n")
    }

    private val WHITESPACE_PATTERN = Regex("[ \\t\\u00A0]+")

    /** EXTRA_MESSAGES(메시지 Bundle 배열) 중 가장 최근 메시지의 (발신자, 본문)을 반환. */
    private fun extractNewestMessage(extras: Bundle): Pair<String, String>? {
        val raw = try {
            extras.getParcelableArray(Notification.EXTRA_MESSAGES)
        } catch (_: Exception) {
            null
        } ?: return null

        var bestText = ""
        var bestSender = ""
        var bestTs = Long.MIN_VALUE
        var lastText = ""
        var lastSender = ""
        for (obj in raw) {
            val bundle = obj as? Bundle ?: continue
            val text = bundle.getCharSequence("text")?.toString()?.trim() ?: continue
            if (text.isEmpty()) continue
            val sender = messagingSender(bundle)
            val ts = bundle.getLong("time", 0L)
            if (lastText.isEmpty()) {
                lastText = text
                lastSender = sender
            }
            if (ts >= bestTs) {
                bestTs = ts
                bestText = text
                bestSender = sender
            }
        }
        val finalText = bestText.ifEmpty { lastText }
        val finalSender = if (bestText.isNotEmpty()) bestSender else lastSender
        if (finalText.isEmpty()) return null
        return Pair(finalSender, finalText)
    }

    @Suppress("DEPRECATION")
    private fun messagingSender(bundle: Bundle): String {
        val legacy = bundle.getCharSequence("sender")?.toString()?.trim()
        if (!legacy.isNullOrEmpty()) return legacy
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            try {
                val person: android.app.Person? = bundle.getParcelable("sender_person")
                val name = person?.name?.toString()?.trim()
                if (!name.isNullOrEmpty()) return name
            } catch (_: Exception) {
            }
        }
        return ""
    }
}

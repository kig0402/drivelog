package com.drivelog.app

import android.app.Notification
import android.content.Intent
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.regex.Pattern

class DriveNotificationListener : NotificationListenerService() {

    companion object {
        const val BROADCAST_HIPASS_DETECTED = "com.drivelog.app.HIPASS_DETECTED"
        const val EXTRA_HIPASS_JSON = "hipass_json"
        private val AMOUNT_PATTERN = Pattern.compile("([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)\\s*원")
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        if (sbn.packageName == applicationContext.packageName) return
        if (!DrivePrefs.isHipassAutoEnabled(this)) return

        val extras = sbn.notification?.extras ?: return
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim() ?: ""
        val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim() ?: ""
        val bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()?.trim() ?: ""
        val combined = listOf(title, text, bigText).filter { it.isNotBlank() }.joinToString(" ")
        if (combined.isBlank()) return

        // 신한카드(고속도로 통행료) / 하이패스 / 한국도로공사 키워드 확인
        val hasKeyword = combined.contains("고속도로 통행료") ||
            combined.contains("고속도로통행료") ||
            combined.contains("하이패스") ||
            combined.contains("한국도로공사")
        if (!hasKeyword) return

        // 승인 취소/거절/실패 제외
        if (combined.contains("취소") || combined.contains("거절") || combined.contains("실패")) return

        val matcher = AMOUNT_PATTERN.matcher(combined)
        if (!matcher.find()) return
        val rawNum = matcher.group(1)?.replace(",", "") ?: return
        val amount = rawNum.toIntOrNull() ?: return
        if (amount <= 0) return

        val postMs = if (sbn.postTime > 0) sbn.postTime else System.currentTimeMillis()
        val dateStr = SimpleDateFormat("yyyy-MM-dd", Locale.KOREA).format(Date(postMs))
        // 분 단위 + 금액으로 중복 알림 방지 해시 생성
        val minuteBucket = postMs / 60000L
        val dedupHash = "${minuteBucket}_${amount}"
        val id = "hipass_${postMs}_${amount}"
        val memoSnippet = if (combined.length > 80) combined.substring(0, 80) + "…" else combined

        val item = JSONObject().apply {
            put("id", id)
            put("date", dateStr)
            put("title", "통행료·하이패스")
            put("totalCost", amount)
            put("memo", "알림 자동 인식 · $memoSnippet")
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
}
